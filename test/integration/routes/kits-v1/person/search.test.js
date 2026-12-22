import { beforeAll, describe, expect, test } from 'vitest'
import Hapi from '@hapi/hapi'
import { emulateUpstreamErrors } from '../../../../../src/common/helpers/fail-action.js'
import {
  orgIdLookup,
  staticPersonData
} from '../../../../../src/factories/id-lookups.js'
import {
  retrieveOrganisation,
  retrieveOrganisationCustomers
} from '../../../../../src/factories/organisation/organisation.factory.js'
import { person } from '../../../../../src/routes/kits-v1/person.js'

// expected responses are what upstream (KITS upgrade) returned for the same kinds of request
describe('POST /person/search', () => {
  // the dedicated search person
  const crn = '9100000000'
  const personId = 9100000
  const [personalIdentifier] = staticPersonData[personId].personalIdentifiers
  // 29 people, across 14 surnames, start with this
  const sharedPrefix = 'Sch'
  let server

  const searchRaw = (
    payload,
    headers = { 'content-type': 'application/json' }
  ) =>
    server.inject({ method: 'POST', url: '/person/search', headers, payload })

  const search = (body) => searchRaw(JSON.stringify(body))

  const byPrefix = (extra = {}) =>
    search({
      searchFieldType: 'CUSTOMER_NAME',
      primarySearchPhrase: sharedPrefix,
      limit: 100,
      ...extra
    })

  beforeAll(async () => {
    server = Hapi.server()
    server.route(person)
    server.ext('onPreResponse', emulateUpstreamErrors)
    await server.initialize()
  })

  describe('name search', () => {
    test.each([['Searchington'], ['searchington'], ['SEA'], ['sea']])(
      'should match the start of the surname for %j, ignoring case',
      async (phrase) => {
        // arrange / act
        const { statusCode, result } = await search({
          searchFieldType: 'CUSTOMER_NAME',
          primarySearchPhrase: phrase
        })

        // assert
        expect(statusCode).toBe(200)
        expect(result._data.map(({ id }) => id)).toContain(personId)
      }
    )

    test.each([
      ['the middle of the surname', 'arc'],
      ['the first name', 'Searchable'],
      ['the full name', 'Searchable Searchington'],
      ['padding around the surname', ' Searchington ']
    ])('should not match %s', async (_, phrase) => {
      // arrange / act
      const { statusCode, result } = await search({
        searchFieldType: 'CUSTOMER_NAME',
        primarySearchPhrase: phrase
      })

      // assert
      expect(statusCode).toBe(200)
      expect(result._data.map(({ id }) => id)).not.toContain(personId)
    })

    test.each([['S'], ['Sc']])(
      'should only match a whole surname for the short phrase %j',
      async (phrase) => {
        // arrange
        const { result: longer } = await byPrefix()

        // act
        const { statusCode, result } = await search({
          searchFieldType: 'CUSTOMER_NAME',
          primarySearchPhrase: phrase
        })

        // assert
        expect(longer._page.totalElements).toBeGreaterThan(0)
        expect(statusCode).toBe(200)
        expect(result._page.totalElements).toBe(0)
      }
    )

    test.each([['Searchable'], ['s'], ['SEA']])(
      'should also match the start of the first name to the secondary phrase %j',
      async (secondarySearchPhrase) => {
        // arrange / act
        const { statusCode, result } = await search({
          searchFieldType: 'CUSTOMER_NAME',
          primarySearchPhrase: 'Searchington',
          secondarySearchPhrase
        })

        // assert
        expect(statusCode).toBe(200)
        expect(result._data.map(({ id }) => id)).toEqual([personId])
      }
    )

    test.each([['x'], ['arch'], [' '], [true]])(
      'should match nobody when the first name does not start with the secondary phrase %j',
      async (secondarySearchPhrase) => {
        // arrange / act
        const { statusCode, result } = await search({
          searchFieldType: 'CUSTOMER_NAME',
          primarySearchPhrase: 'Searchington',
          secondarySearchPhrase
        })

        // assert
        expect(statusCode).toBe(200)
        expect(result._page.totalElements).toBe(0)
      }
    )

    test.each([[null], ['']])(
      'should ignore the secondary phrase %j',
      async (secondarySearchPhrase) => {
        // arrange / act
        const { result } = await search({
          searchFieldType: 'CUSTOMER_NAME',
          primarySearchPhrase: 'Searchington',
          secondarySearchPhrase
        })

        // assert
        expect(result._data.map(({ id }) => id)).toEqual([personId])
      }
    )
  })

  test.each([
    ['CUSTOMER_REFERENCE', crn],
    ['PERSONAL_IDENTIFIER', personalIdentifier]
  ])(
    'should ignore the secondary phrase for a %s search',
    async (searchFieldType, primarySearchPhrase) => {
      // arrange / act
      const { result } = await search({
        searchFieldType,
        primarySearchPhrase,
        secondarySearchPhrase: 'x'
      })

      // assert
      expect(result._data.map(({ id }) => id)).toEqual([personId])
    }
  )

  test('should sort by full name, comparing characters exactly', async () => {
    // arrange / act
    const { result } = await byPrefix()

    // assert
    const names = result._data.map(({ fullName }) => fullName)
    expect(names.length).toBeGreaterThan(2)
    expect(names).toEqual(names.toSorted())
  })

  test('should sort people with the same full name by id', async () => {
    // arrange / act
    const { result } = await search({
      searchFieldType: 'CUSTOMER_NAME',
      primarySearchPhrase: 'Control',
      secondarySearchPhrase: 'Clean'
    })

    // assert
    const ids = result._data.map(({ id }) => id)
    expect(new Set(result._data.map(({ fullName }) => fullName)).size).toBe(1)
    expect(ids.length).toBeGreaterThan(1)
    expect(ids).toEqual(ids.toSorted((a, b) => a - b))
  })

  test('should return an empty string for a person without an email address', async () => {
    // arrange
    const personWithoutEmail = '9610000085'

    // act
    const { result } = await search({
      searchFieldType: 'CUSTOMER_REFERENCE',
      primarySearchPhrase: personWithoutEmail
    })

    // assert
    expect(result._data).toHaveLength(1)
    expect(result._data[0].email).toBe('')
  })

  describe('paging', () => {
    test.each([
      ['no offset or limit', {}, 0, 20],
      ['a limit of 0', { offset: 0, limit: 0 }, 0, 20],
      ['a null limit', { limit: null }, 0, 20],
      ['an empty string limit', { limit: '' }, 0, 20],
      ['a limit over 100', { limit: 101 }, 0, 20],
      ['a limit of 100', { limit: 100 }, 0, 100],
      ['a padded, signed string limit', { limit: ' +5 ' }, 0, 5],
      ['a decimal limit', { limit: 5.9 }, 0, 5],
      ['an offset inside the second page', { offset: 9, limit: 5 }, 1, 5],
      ['a decimal offset', { offset: 10.5, limit: 5 }, 2, 5],
      ['a small negative offset', { offset: -4, limit: 5 }, 0, 5],
      ['an offset with a limit over 100', { offset: 40, limit: 200 }, 2, 20]
    ])(
      'should use page and size for %s',
      async (_, paging, expectedPage, expectedSize) => {
        // arrange
        const { result: all } = await byPrefix()

        // act
        const { statusCode, result } = await byPrefix({
          limit: undefined,
          ...paging
        })

        // assert
        expect(statusCode).toBe(200)
        const start = expectedPage * expectedSize
        expect(result._data).toEqual(
          all._data.slice(start, start + expectedSize)
        )
        expect(result._page).toEqual({
          number: expectedPage,
          size: expectedSize,
          totalPages: Math.ceil(all._page.totalElements / expectedSize),
          numberOfElements: result._data.length,
          totalElements: all._page.totalElements
        })
      }
    )

    test('should return an empty page past the end, with its number', async () => {
      // arrange / act
      const { statusCode, result } = await byPrefix({ offset: 1000, limit: 20 })

      // assert
      expect(statusCode).toBe(200)
      expect(result._data).toEqual([])
      expect(result._page.number).toBe(50)
    })

    test.each([
      ['a negative limit', { limit: -1 }],
      ['a negative page', { offset: -5, limit: 5 }]
    ])('should return a 500 for %s', async (_, paging) => {
      // arrange / act
      const { statusCode, result } = await byPrefix(paging)

      // assert
      expect(statusCode).toBe(500)
      expect(result).toEqual({
        code: 500,
        message: 'HTTP 500 Internal Server Error'
      })
    })
  })

  describe('long phrases', () => {
    // 2 bytes in utf-8
    const twoByteChar = '\u00e9'

    test.each([
      ['CUSTOMER_REFERENCE', 32767],
      ['PERSONAL_IDENTIFIER', 32767],
      ['CUSTOMER_POSTCODE', 32767],
      ['CUSTOMER_NAME', 32766]
    ])(
      'should search with a %s phrase of %i bytes, and return a 500 for one more byte',
      async (searchFieldType, maxBytes) => {
        // arrange
        const atLimit = `${'a'.repeat(maxBytes - 2)}${twoByteChar}`
        const overLimit = `${'a'.repeat(maxBytes - 1)}${twoByteChar}`

        // act
        const accepted = await search({
          searchFieldType,
          primarySearchPhrase: atLimit
        })
        const rejected = await search({
          searchFieldType,
          primarySearchPhrase: overLimit
        })

        // assert
        expect(accepted.statusCode).toBe(200)
        expect(rejected.statusCode).toBe(500)
        expect(rejected.result).toEqual({
          code: 500,
          message: 'HTTP 500 Internal Server Error'
        })
      }
    )

    test('should return a 500 for a name search first name phrase over 32766 bytes', async () => {
      // arrange / act
      const accepted = await search({
        searchFieldType: 'CUSTOMER_NAME',
        primarySearchPhrase: 'Searchington',
        secondarySearchPhrase: 'a'.repeat(32766)
      })
      const rejected = await search({
        searchFieldType: 'CUSTOMER_NAME',
        primarySearchPhrase: 'Searchington',
        secondarySearchPhrase: 'a'.repeat(32767)
      })

      // assert
      expect(accepted.statusCode).toBe(200)
      expect(rejected.statusCode).toBe(500)
    })

    test.each([
      [
        'a VENDOR_NUMBER phrase',
        {
          searchFieldType: 'VENDOR_NUMBER',
          primarySearchPhrase: 'a'.repeat(65535)
        }
      ],
      [
        'a TRADER_NUMBER phrase',
        {
          searchFieldType: 'TRADER_NUMBER',
          primarySearchPhrase: 'a'.repeat(65535)
        }
      ],
      [
        'a CUSTOMER_REFERENCE secondary phrase',
        {
          searchFieldType: 'CUSTOMER_REFERENCE',
          primarySearchPhrase: crn,
          secondarySearchPhrase: 'a'.repeat(65535)
        }
      ]
    ])('should not limit %s', async (_, body) => {
      // arrange / act
      const { statusCode } = await search(body)

      // assert
      expect(statusCode).toBe(200)
    })
  })

  test.each([
    ['lowercase', 'customer_reference'],
    ['mixed case', 'Customer_Reference'],
    ['padded', ' \tCUSTOMER_REFERENCE ']
  ])('should accept a %s searchFieldType', async (_, searchFieldType) => {
    // arrange / act
    const { statusCode, result } = await search({
      searchFieldType,
      primarySearchPhrase: crn
    })

    // assert
    expect(statusCode).toBe(200)
    expect(result._data.map(({ id }) => id)).toEqual([personId])
  })

  test.each([
    ['in any case', 'APPLICATION/JSON'],
    ['with parameters', 'application/json ;x=y']
  ])(
    'should read a body sent as application/json %s',
    async (_, contentType) => {
      // arrange / act
      const { statusCode } = await searchRaw(
        JSON.stringify({
          searchFieldType: 'CUSTOMER_REFERENCE',
          primarySearchPhrase: crn
        }),
        { 'content-type': contentType }
      )

      // assert
      expect(statusCode).toBe(200)
    }
  )

  test.each([
    ['no slash', 'json'],
    ['two slashes', 'a/b/c'],
    ['multipart without a boundary', 'multipart/form-data']
  ])(
    'should return a 400 for a content-type with %s',
    async (_, contentType) => {
      // arrange / act
      const { statusCode, result } = await searchRaw(
        JSON.stringify({
          searchFieldType: 'CUSTOMER_REFERENCE',
          primarySearchPhrase: crn
        }),
        { 'content-type': contentType }
      )

      // assert
      expect(statusCode).toBe(400)
      expect(result).toEqual({ code: 400, message: 'HTTP 400 Bad Request' })
    }
  )

  test.each([
    ['missing', {}],
    ['text/plain', { 'content-type': 'text/plain' }],
    ['a json variant', { 'content-type': 'application/vnd.api+json' }],
    ['any other json subtype', { 'content-type': 'text/json' }],
    ['text/x-json', { 'content-type': 'text/x-json' }]
  ])('should return a 415 when the content-type is %s', async (_, headers) => {
    // arrange / act
    const { statusCode, result } = await searchRaw(
      JSON.stringify({
        searchFieldType: 'CUSTOMER_REFERENCE',
        primarySearchPhrase: crn
      }),
      headers
    )

    // assert
    expect(statusCode).toBe(415)
    expect(result).toEqual({
      code: 415,
      message: 'HTTP 415 Unsupported Media Type'
    })
  })

  test.each([
    ['broken JSON', '{"searchFieldType":'],
    ['an array', '[]'],
    ['a string', '"x"'],
    ['a number', '5'],
    [
      'an unknown searchFieldType',
      '{"searchFieldType":"BOGUS","primarySearchPhrase":"1"}'
    ],
    [
      'an empty searchFieldType',
      '{"searchFieldType":" ","primarySearchPhrase":"9100000000"}'
    ],
    [
      'a numeric searchFieldType',
      '{"searchFieldType":1,"primarySearchPhrase":"9100000000"}'
    ],
    [
      'a boolean searchFieldType',
      '{"searchFieldType":true,"primarySearchPhrase":"9100000000"}'
    ],
    [
      'an object phrase, without a searchFieldType',
      '{"primarySearchPhrase":{"a":1}}'
    ],
    [
      'an array phrase',
      '{"searchFieldType":"CUSTOMER_REFERENCE","primarySearchPhrase":[]}'
    ],
    [
      'an array secondary phrase',
      '{"searchFieldType":"CUSTOMER_NAME","primarySearchPhrase":"Sea","secondarySearchPhrase":[]}'
    ],
    ['a non-numeric limit', '{"limit":"abc"}'],
    [
      'a decimal string limit',
      '{"searchFieldType":"CUSTOMER_NAME","primarySearchPhrase":"Sea","limit":"1.5"}'
    ],
    [
      'a boolean limit',
      '{"searchFieldType":"CUSTOMER_NAME","primarySearchPhrase":"Sea","limit":true}'
    ],
    [
      'a limit over int32',
      `{"searchFieldType":"CUSTOMER_NAME","primarySearchPhrase":"Sea","limit":${2 ** 31}}`
    ],
    [
      'an offset under int32',
      `{"searchFieldType":"CUSTOMER_NAME","primarySearchPhrase":"Sea","offset":${-(2 ** 31) - 1}}`
    ]
  ])('should return a 400 for %s', async (_, payload) => {
    // arrange / act
    const { statusCode, result } = await searchRaw(payload)

    // assert
    expect(statusCode).toBe(400)
    expect(result).toEqual({ code: 400, message: 'Unable to process JSON' })
  })

  test.each([
    ['an empty body', ''],
    ['a null body', 'null'],
    ['an empty object', '{}'],
    ['no searchFieldType', '{"primarySearchPhrase":"9100000000"}'],
    [
      'a null searchFieldType',
      '{"searchFieldType":null,"primarySearchPhrase":"9100000000"}'
    ],
    ['no primarySearchPhrase', '{"searchFieldType":"CUSTOMER_REFERENCE"}'],
    [
      'no primarySearchPhrase, with a negative limit',
      '{"searchFieldType":"CUSTOMER_REFERENCE","limit":-1}'
    ]
  ])('should return a logged 500 for %s', async (_, payload) => {
    // arrange / act
    const { statusCode, result } = await searchRaw(payload)

    // assert
    expect(statusCode).toBe(500)
    expect(result.message).toMatch(
      /^There was an error processing your request\. It has been logged/
    )
  })

  test.each([
    [
      'a boolean CRN',
      { searchFieldType: 'CUSTOMER_REFERENCE', primarySearchPhrase: true }
    ],
    [
      'a 9-digit numeric CRN',
      { searchFieldType: 'CUSTOMER_REFERENCE', primarySearchPhrase: 812345678 }
    ],
    [
      'a short phrase, with a negative limit',
      {
        searchFieldType: 'CUSTOMER_REFERENCE',
        primarySearchPhrase: '1',
        limit: -1
      }
    ]
  ])('should return a 400 for %s', async (_, body) => {
    // arrange / act
    const { statusCode, result } = await search(body)

    // assert
    expect(statusCode).toBe(400)
    expect(result).toEqual({ code: 400, message: 'HTTP 400 Bad Request' })
  })

  describe('organisation search types', () => {
    // an organisation with people, whose details still find nobody
    const orgId = Object.keys(orgIdLookup).find(
      (id) => retrieveOrganisationCustomers(id).length > 0
    )

    test.each([
      ['SBI', (org) => org.sbi],
      ['BUSINESS_NAME', (org) => org.name],
      ['BUSINESS_POSTCODE', (org) => org.address.postalCode],
      [' sbi ', (org) => `${org.sbi}`]
    ])(
      "should find nobody by %s, even for an organisation's own details",
      async (searchFieldType, phraseOf) => {
        // arrange
        const primarySearchPhrase = phraseOf(retrieveOrganisation(orgId))

        // act
        const { statusCode, result } = await search({
          searchFieldType,
          primarySearchPhrase
        })

        // assert
        expect(statusCode).toBe(200)
        expect(result).toEqual({
          _data: [],
          _page: {
            number: 0,
            size: 20,
            totalPages: 0,
            numberOfElements: 0,
            totalElements: 0
          }
        })
      }
    )

    test.each([
      ['an 8-character SBI', 'SBI', '85000000'],
      ['a 1-character BUSINESS_NAME', 'BUSINESS_NAME', 'a'],
      ['a 4-character numeric SBI', 'SBI', 1234],
      ['a true BUSINESS_POSTCODE', 'BUSINESS_POSTCODE', true]
    ])(
      'should return a 400 for %s',
      async (_, searchFieldType, primarySearchPhrase) => {
        // arrange / act
        const { statusCode, result } = await search({
          searchFieldType,
          primarySearchPhrase
        })

        // assert
        expect(statusCode).toBe(400)
        expect(result).toEqual({ code: 400, message: 'HTTP 400 Bad Request' })
      }
    )

    test.each([
      ['a 2-character BUSINESS_NAME', 'BUSINESS_NAME', '12'],
      ['a false BUSINESS_POSTCODE', 'BUSINESS_POSTCODE', false],
      ['a 40000-character SBI', 'SBI', 'x'.repeat(40000)]
    ])('should accept %s', async (_, searchFieldType, primarySearchPhrase) => {
      // arrange / act
      const { statusCode } = await search({
        searchFieldType,
        primarySearchPhrase
      })

      // assert
      expect(statusCode).toBe(200)
    })

    test('should return a 500 for a negative page', async () => {
      // arrange / act
      const { statusCode } = await search({
        searchFieldType: 'SBI',
        primarySearchPhrase: '850000001',
        offset: -40,
        limit: 20
      })

      // assert
      expect(statusCode).toBe(500)
    })
  })

  test.each([
    ['a negative number', -123456789012],
    ['a small decimal', 1.23456789],
    ['a boolean postcode', false]
  ])('should search for %s as text', async (_, primarySearchPhrase) => {
    // arrange / act
    const { statusCode, result } = await search({
      searchFieldType:
        typeof primarySearchPhrase === 'boolean'
          ? 'CUSTOMER_POSTCODE'
          : 'CUSTOMER_REFERENCE',
      primarySearchPhrase
    })

    // assert
    expect(statusCode).toBe(200)
    expect(result._page.totalElements).toBe(0)
  })

  // upstream measures a number phrase as it is written, not as its value would be written
  test.each([
    ['100000000.0', 200],
    ['0.00000001', 200],
    ['1e+20', 400],
    ['1e8', 400]
  ])(
    'should measure a CRN written as %s as written',
    async (writtenPhrase, expectedStatus) => {
      // arrange / act
      const { statusCode } = await searchRaw(
        `{"searchFieldType":"CUSTOMER_REFERENCE","primarySearchPhrase":${writtenPhrase}}`
      )

      // assert
      expect(statusCode).toBe(expectedStatus)
    }
  )
})

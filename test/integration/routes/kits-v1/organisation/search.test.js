import Hapi from '@hapi/hapi'
import { emulateUpstreamErrors } from '../../../../../src/common/helpers/fail-action.js'
import { organisation } from '../../../../../src/routes/kits-v1/organisation.js'

// expected responses are what upstream (KITS upgrade) returned for the same kinds of request
describe('POST /organisation/search', () => {
  // the dedicated search organisation, and the other one with its vendor and trader numbers
  const orgId = 9100000
  const sbi = '810000000'
  const additionalSbi = '810000009'
  const otherOrgId = 9200000
  // 100 organisations' names start with this, ignoring case
  const sharedPrefix = 'in'
  // 10 organisations have this name
  const tiedName = 'Clean control'
  let server

  const searchRaw = (
    payload,
    headers = { 'content-type': 'application/json' }
  ) =>
    server.inject({
      method: 'POST',
      url: '/organisation/search',
      headers,
      payload
    })

  const search = (body) => searchRaw(JSON.stringify(body))

  // a body with the phrase as raw json, as upstream measures a phrase as it is written
  const searchWritten = (searchFieldType, writtenPhrase) =>
    searchRaw(
      `{"searchFieldType":"${searchFieldType}","primarySearchPhrase":${writtenPhrase}}`
    )

  const ids = (result) => result._data.map(({ id }) => id)

  const emptyUnpagedResult = {
    _data: [],
    _page: {
      number: 0,
      size: 0,
      totalPages: 1,
      numberOfElements: 0,
      totalElements: 0
    }
  }

  beforeAll(async () => {
    server = Hapi.server()
    server.route(organisation)
    server.ext('onPreResponse', emulateUpstreamErrors)
    await server.initialize()
  })

  describe('matching', () => {
    it.each([
      ['its SBI', 'SBI', sbi],
      ['its SBI as a number', 'SBI', Number(sbi)],
      ['an additional SBI', 'SBI', additionalSbi],
      [
        'its postcode, ignoring case and spaces',
        'BUSINESS_POSTCODE',
        'ab123cd'
      ],
      ['the start of its name, ignoring case', 'BUSINESS_NAME', 'bLuE bArN f']
    ])(
      'should find the organisation by %s',
      async (_, searchFieldType, primarySearchPhrase) => {
        // arrange / act
        const { statusCode, result } = await search({
          searchFieldType,
          primarySearchPhrase
        })

        // assert
        expect(statusCode).toBe(200)
        expect(ids(result)).toEqual([orgId])
        expect(result._data[0]).toEqual(
          expect.objectContaining({
            sbi: Number(sbi),
            additionalSbiIds: [Number(additionalSbi)],
            name: 'Blue Barn Farm'
          })
        )
      }
    )

    it.each([
      ['an SBI with a space', 'SBI', ` ${sbi}`],
      ['the middle of a name', 'BUSINESS_NAME', 'Barn Farm'],
      ['a name with a leading space', 'BUSINESS_NAME', ' Blue Barn Farm'],
      ['part of a postcode', 'BUSINESS_POSTCODE', 'AB12 3C'],
      ['the middle of a vendor number', 'VENDOR_NUMBER', '234560'],
      ['an SBI nobody has', 'SBI', '899999999']
    ])(
      'should find nothing by %s',
      async (_, searchFieldType, primarySearchPhrase) => {
        // arrange / act
        const { statusCode, result } = await search({
          searchFieldType,
          primarySearchPhrase
        })

        // assert
        expect(statusCode).toBe(200)
        expect(result._data).toEqual([])
      }
    )

    it.each([
      ['VENDOR_NUMBER', '123456'],
      ['TRADER_NUMBER', '654321'],
      ['BUSINESS_NAME', 'blue']
    ])(
      'should find every organisation whose %s starts with %s, sorted by name',
      async (searchFieldType, primarySearchPhrase) => {
        // arrange / act
        const { result } = await search({
          searchFieldType,
          primarySearchPhrase
        })

        // assert
        // 'Blue Barn' sorts before 'Blue Barn Farm'
        expect(ids(result)).toEqual([otherOrgId, orgId])
      }
    )

    it.each([
      ['CUSTOMER_REFERENCE', '9100000000'],
      ['PERSONAL_IDENTIFIER', '910000001'], // sfd-id-check: allow - personal identifier
      ['CUSTOMER_NAME', 'Searchington'],
      ['CUSTOMER_POSTCODE', 'AB12 3CD']
    ])(
      "should find nothing by the person search's %s",
      async (searchFieldType, primarySearchPhrase) => {
        // arrange / act
        const { statusCode, result } = await search({
          searchFieldType,
          primarySearchPhrase,
          offset: 40,
          limit: 5
        })

        // assert
        expect(statusCode).toBe(200)
        expect(result).toEqual(emptyUnpagedResult)
      }
    )
  })

  describe('order', () => {
    it('should sort by name, comparing characters exactly', async () => {
      // arrange / act
      const { result } = await search({
        searchFieldType: 'BUSINESS_NAME',
        primarySearchPhrase: sharedPrefix,
        limit: 100
      })

      // assert
      const names = result._data.map(({ name }) => name)
      expect(names).toHaveLength(100)
      expect(names).toEqual([...names].sort())
    })

    it('should sort organisations with the same name by id', async () => {
      // arrange / act
      const { result } = await search({
        searchFieldType: 'BUSINESS_NAME',
        primarySearchPhrase: tiedName,
        limit: 100
      })

      // assert
      expect(result._data.map(({ name }) => name)).toEqual(
        Array(10).fill(tiedName)
      )
      expect(ids(result)).toEqual([...ids(result)].sort((a, b) => a - b))
    })
  })

  describe('paging', () => {
    it.each([
      ['no limit', {}, 0, 20],
      ['a limit of 0', { limit: 0 }, 0, 20],
      ['a limit over 100', { limit: 101 }, 0, 20],
      ['a decimal limit', { limit: 7.9 }, 0, 7],
      ['a limit as a string', { limit: ' 7 ' }, 0, 7],
      ['an offset inside a page', { offset: 25, limit: 20 }, 1, 20],
      ['a small negative offset', { offset: -1, limit: 20 }, 0, 20]
    ])(
      'should page a business name search given %s',
      async (_, paging, number, size) => {
        // arrange
        const { result: all } = await search({
          searchFieldType: 'BUSINESS_NAME',
          primarySearchPhrase: sharedPrefix,
          limit: 100
        })

        // act
        const { statusCode, result } = await search({
          searchFieldType: 'BUSINESS_NAME',
          primarySearchPhrase: sharedPrefix,
          ...paging
        })

        // assert
        expect(statusCode).toBe(200)
        expect(result).toEqual({
          _data: all._data.slice(number * size, (number + 1) * size),
          _page: {
            number,
            size,
            totalPages: Math.ceil(100 / size),
            numberOfElements: size,
            totalElements: 100
          }
        })
      }
    )

    it('should return an empty page past the end, with its number', async () => {
      // arrange / act
      const { result } = await search({
        searchFieldType: 'BUSINESS_POSTCODE',
        primarySearchPhrase: 'ZZ99 9ZZ',
        offset: 40,
        limit: 5
      })

      // assert
      expect(result._page).toEqual({
        number: 8,
        size: 5,
        totalPages: 0,
        numberOfElements: 0,
        totalElements: 0
      })
    })

    it.each([
      ['no paging', {}, [orgId]],
      ['a later page that starts at the end', { offset: 1, limit: 1 }, []]
    ])(
      'should return an SBI search as one page sized to its results, given %s',
      async (_, paging, expectedIds) => {
        // arrange / act
        const { statusCode, result } = await search({
          searchFieldType: 'SBI',
          primarySearchPhrase: sbi,
          ...paging
        })

        // assert
        expect(statusCode).toBe(200)
        expect(ids(result)).toEqual(expectedIds)
        expect(result._page).toEqual({
          number: 0,
          size: expectedIds.length,
          totalPages: 1,
          numberOfElements: expectedIds.length,
          totalElements: expectedIds.length
        })
      }
    )

    it('should return the second vendor number match on the second page of 1', async () => {
      // arrange / act
      const { result } = await search({
        searchFieldType: 'VENDOR_NUMBER',
        primarySearchPhrase: '123456',
        offset: 1,
        limit: 1
      })

      // assert
      expect(ids(result)).toEqual([orgId])
      expect(result._page).toEqual(
        expect.objectContaining({ number: 0, size: 1, totalElements: 1 })
      )
    })

    it.each([
      ['an SBI nobody has', 'SBI', '899999999', { offset: 1, limit: 1 }],
      ['an SBI', 'SBI', sbi, { offset: 5, limit: 5 }],
      ['a vendor number', 'VENDOR_NUMBER', '123456', { offset: 100 }],
      ['a trader number', 'TRADER_NUMBER', '654321', { offset: 20, limit: 20 }]
    ])(
      'should return a 500 for a page past the results of %s',
      async (_, searchFieldType, primarySearchPhrase, paging) => {
        // arrange / act
        const { statusCode, result } = await search({
          searchFieldType,
          primarySearchPhrase,
          ...paging
        })

        // assert
        expect(statusCode).toBe(500)
        expect(result).toEqual({
          code: 500,
          message: 'HTTP 500 Internal Server Error'
        })
      }
    )

    it.each([
      ['a negative limit', 'BUSINESS_NAME', { limit: -1 }],
      ['a negative page', 'BUSINESS_NAME', { offset: -20, limit: 20 }],
      ['a negative page of a person type', 'CUSTOMER_NAME', { offset: -40 }]
    ])('should return a 500 for %s', async (_, searchFieldType, paging) => {
      // arrange / act
      const { statusCode } = await search({
        searchFieldType,
        primarySearchPhrase: 'Searchington',
        ...paging
      })

      // assert
      expect(statusCode).toBe(500)
    })
  })

  describe('phrases', () => {
    it.each([
      ['an 8-character SBI', 'SBI', '"81000000"'],
      ['a 1-character name', 'BUSINESS_NAME', '"B"'],
      ['a 4-character postcode', 'BUSINESS_POSTCODE', '"AB12"'],
      ['a 5-character vendor number', 'VENDOR_NUMBER', '"12345"'],
      ['a 9-character CRN', 'CUSTOMER_REFERENCE', '"810000000"'],
      ['a boolean SBI', 'SBI', 'true'],
      ['an exponent SBI, 3 characters as written', 'SBI', '1e8']
    ])(
      'should return a 400 for %s',
      async (_, searchFieldType, writtenPhrase) => {
        // arrange / act
        const { statusCode, result } = await searchWritten(
          searchFieldType,
          writtenPhrase
        )

        // assert
        expect(statusCode).toBe(400)
        expect(result).toEqual({ code: 400, message: 'HTTP 400 Bad Request' })
      }
    )

    it.each([
      ['a negative number SBI', 'SBI', '-12345678'],
      ['a decimal SBI', 'SBI', '12345.678'],
      ['a padded decimal SBI', 'SBI', '1.0000000'],
      ['a true business name', 'BUSINESS_NAME', 'true'],
      ['a false business postcode', 'BUSINESS_POSTCODE', 'false']
    ])(
      'should accept %s, long enough as written',
      async (_, searchFieldType, writtenPhrase) => {
        // arrange / act
        const { statusCode } = await searchWritten(
          searchFieldType,
          writtenPhrase
        )

        // assert
        expect(statusCode).toBe(200)
      }
    )

    it.each([
      ['a business name', 'BUSINESS_NAME', 32766],
      ['a business postcode', 'BUSINESS_POSTCODE', 32767],
      ['a trader number', 'TRADER_NUMBER', 32766]
    ])(
      'should return a 500 for %s over %s UTF-8 bytes',
      async (_, searchFieldType, maxBytes) => {
        // arrange
        const accepted = 'é'.repeat(maxBytes / 2 - (maxBytes % 2 ? 0.5 : 0))
        const longest = accepted + (maxBytes % 2 ? 'a' : '')

        // act
        const ok = await search({
          searchFieldType,
          primarySearchPhrase: longest
        })
        const tooLong = await search({
          searchFieldType,
          primarySearchPhrase: `${longest}a`
        })

        // assert
        expect(ok.statusCode).toBe(200)
        expect(tooLong.statusCode).toBe(500)
      }
    )

    it.each([['SBI'], ['VENDOR_NUMBER'], ['CUSTOMER_NAME']])(
      'should not limit a %s phrase',
      async (searchFieldType) => {
        // arrange / act
        const { statusCode } = await search({
          searchFieldType,
          primarySearchPhrase: '1'.repeat(65535)
        })

        // assert
        expect(statusCode).toBe(200)
      }
    )

    it.each([
      ['lowercase', 'sbi'],
      ['padded', ' \tSBI ']
    ])('should accept a %s searchFieldType', async (_, searchFieldType) => {
      // arrange / act
      const { result } = await search({
        searchFieldType,
        primarySearchPhrase: sbi
      })

      // assert
      expect(ids(result)).toEqual([orgId])
    })
  })

  describe('errors', () => {
    it.each([
      ['missing', {}],
      ['text/plain', { 'content-type': 'text/plain' }]
    ])(
      'should return a 415 when the content-type is %s',
      async (_, headers) => {
        // arrange / act
        const { statusCode, result } = await searchRaw(
          JSON.stringify({ searchFieldType: 'SBI', primarySearchPhrase: sbi }),
          headers
        )

        // assert
        expect(statusCode).toBe(415)
        expect(result).toEqual({
          code: 415,
          message: 'HTTP 415 Unsupported Media Type'
        })
      }
    )

    it.each([
      ['broken JSON', '{"searchFieldType":'],
      ['an array', '[]'],
      [
        'an unknown searchFieldType',
        '{"searchFieldType":"BOGUS","primarySearchPhrase":"1"}'
      ],
      [
        'an empty searchFieldType',
        '{"searchFieldType":" ","primarySearchPhrase":"810000000"}'
      ],
      [
        'an object phrase',
        '{"searchFieldType":"SBI","primarySearchPhrase":{}}'
      ],
      [
        'an object secondary phrase',
        '{"searchFieldType":"SBI","primarySearchPhrase":"810000000","secondarySearchPhrase":{}}'
      ],
      [
        'a limit that is not a number',
        '{"searchFieldType":"SBI","primarySearchPhrase":"810000000","limit":"x"}'
      ],
      [
        'an offset over an int32',
        `{"searchFieldType":"SBI","primarySearchPhrase":"810000000","offset":${2 ** 31}}`
      ]
    ])(
      'should return a 400 "Unable to process JSON" for %s',
      async (_, body) => {
        // arrange / act
        const { statusCode, result } = await searchRaw(body)

        // assert
        expect(statusCode).toBe(400)
        expect(result).toEqual({ code: 400, message: 'Unable to process JSON' })
      }
    )

    it.each([
      ['an empty body', ''],
      ['a null body', 'null'],
      ['an empty object', '{}'],
      ['no searchFieldType', '{"primarySearchPhrase":"810000000"}'],
      ['no primarySearchPhrase', '{"searchFieldType":"SBI"}'],
      [
        'a null primarySearchPhrase',
        '{"searchFieldType":"SBI","primarySearchPhrase":null}'
      ]
    ])('should return a logged 500 for %s', async (_, body) => {
      // arrange / act
      const { statusCode, result } = await searchRaw(body)

      // assert
      expect(statusCode).toBe(500)
      expect(result.message).toMatch(
        /^There was an error processing your request\. It has been logged/
      )
    })
  })
})

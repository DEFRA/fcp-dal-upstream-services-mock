import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import Hapi from '@hapi/hapi'
import { emulateUpstreamErrors } from '../../../../src/common/helpers/fail-action.js'
import { personIdToOrgIds } from '../../../../src/factories/id-lookups.js'
import { notifications } from '../../../../src/routes/kits-v1/messages.js'
import { loadSchema } from '../../../../src/utils/validatePayload.js'

describe('GET /notifications', () => {
  // 13 messages
  const personId = 11111111
  const organisationId = 111111111 // sfd-id-check: allow - organisation ID
  // 15 messages set up in id-lookups.js, the last 5 archived
  const staticPersonId = 11111141
  const staticOrganisationId = 333333334 // sfd-id-check: allow - organisation ID

  const badFilter = {
    code: 400,
    message:
      'query param filter must be one of [archived, notArchived, notArchivedRead, notArchivedNotRead]'
  }
  const badRequest = { code: 400, message: 'HTTP 400 Bad Request' }
  const notFound = { code: 404, message: 'HTTP 404 Not Found' }
  const serverError = {
    code: 500,
    message: expect.stringMatching(
      /^There was an error processing your request\. It has been logged \(ID [0-9a-f]{16}\)\.$/
    )
  }
  const noMessages = {
    notifications: [],
    resultCount: 0,
    readCount: 0,
    unreadCount: 0
  }

  let server

  const get = async (query) => {
    const { statusCode, payload } = await server.inject({
      method: 'GET',
      url: `/notifications${query}`
    })
    return { statusCode, body: JSON.parse(payload) }
  }
  const getIds = async (query) =>
    (await get(query)).body.notifications.map(({ id }) => id)

  beforeAll(async () => {
    server = Hapi.server()
    server.ext('onPreResponse', emulateUpstreamErrors)
    server.route(notifications)
    await server.initialize()
  })

  afterAll(async () => {
    await server.stop({ timeout: 0 })
  })

  test('should match the schema', async () => {
    // arrange
    const schema = await loadSchema(
      'routes/kits-v1/notifications-schema.oas.yml'
    )
    const responseSchema =
      schema.paths['/notifications'].get.responses['200'].content[
        'application/json'
      ].schema

    // act
    const { statusCode, body } = await get(`?personId=${personId}`)

    // assert
    expect(statusCode).toBe(200)
    expect(body.notifications).not.toEqual([])
    expect(body).toConformToSchema(responseSchema)
  })

  test('should return the messages for the person and organisation, newest first', async () => {
    // act
    const { body } = await get(
      `?personId=${personId}&organisationId=${organisationId}`
    )

    // assert
    const created = body.notifications.map(({ createdAt }) => createdAt)
    expect(body.notifications).toHaveLength(13)
    expect(created).toEqual(created.toSorted((a, b) => b - a))
    expect(
      body.notifications.every(
        (message) =>
          message.personId === personId &&
          message.organisationId === organisationId
      )
    ).toBe(true)
  })

  test.each(['', '&organisationId=', '&organisationId'])(
    'should return messages for every organisation of the person for "%s"',
    async (query) => {
      // arrange
      const linkedPersonId = Object.keys(personIdToOrgIds).find(
        (id) => personIdToOrgIds[id].length > 10
      )
      const orgIds = personIdToOrgIds[linkedPersonId]
      const perOrg = await Promise.all(
        orgIds.map((orgId) =>
          get(`?personId=${linkedPersonId}&organisationId=${orgId}&size=0`)
        )
      )

      // act
      const { body } = await get(`?personId=${linkedPersonId}&size=0${query}`)

      // assert
      const sum = (name) =>
        perOrg.reduce((total, org) => total + org.body[name], 0)
      expect(body.notifications).toHaveLength(sum('resultCount'))
      expect(body.resultCount).toBe(sum('resultCount'))
      expect(body.readCount).toBe(sum('readCount'))
      expect(body.unreadCount).toBe(sum('unreadCount'))
    }
  )

  test.each([
    ['person that does not exist', '?personId=99999999'],
    [
      'organisation that does not exist',
      `?personId=${personId}&organisationId=0`
    ],
    [
      'organisation the person is not linked to',
      `?personId=${personId}&organisationId=${staticOrganisationId}`
    ],
    ['negative personId', `?personId=-${personId}`],
    ['126 digit personId', `?personId=${'9'.repeat(126)}`],
    [
      '126 digit organisationId',
      `?personId=${personId}&organisationId=${'9'.repeat(126)}`
    ]
  ])('should return no messages for a %s', async (_name, query) => {
    // act
    const { statusCode, body } = await get(query)

    // assert
    expect(statusCode).toBe(200)
    expect(body).toEqual(noMessages)
  })

  test.each([
    `?personId=%2B${personId}`,
    `?personId=00${personId}`,
    `?personId=${personId}&personId=abc`
  ])('should read the personId of %s', async (query) => {
    // act
    const { statusCode, body } = await get(query)

    // assert
    expect(statusCode).toBe(200)
    expect(body).toEqual((await get(`?personId=${personId}`)).body)
  })

  describe('pages', () => {
    const query = `?personId=${staticPersonId}&organisationId=${staticOrganisationId}`
    let allIds

    beforeAll(async () => {
      allIds = await getIds(query)
    })

    test.each([
      ['page=1', 0, 15],
      ['page=2', 15, 15],
      ['page=', 0, 15],
      ['page=0', 0, 15],
      ['page=-1', 0, 15],
      ['page=-2147483648', 0, 15], // sfd-id-check: allow - int32 limit
      ['page=%2B1', 0, 15],
      ['page=1&page=abc', 0, 15],
      ['page=42949673', 15, 15], // the last page before the offset overflows an int32
      ['page=85899347', 4, 15], // the offset overflows to 4
      ['size=', 0, 15],
      ['size=10', 0, 10],
      ['size=10&page=2', 10, 15],
      ['size=10&page=-5', 0, 10],
      ['size=0', 0, 15],
      ['size=0&page=2', 0, 15],
      ['size=-1', 0, 15],
      ['size=2147483647', 0, 15], // sfd-id-check: allow - int32 limit
      ['size=2147483647&page=2', 15, 15], // sfd-id-check: allow - int32 limit
      ['size=-2147483648&page=3', 0, 15] // sfd-id-check: allow - int32 limit
    ])(
      'should return the right messages for %s',
      async (pageQuery, start, end) => {
        // act
        const { statusCode, body } = await get(`${query}&${pageQuery}`)

        // assert
        expect(statusCode).toBe(200)
        expect(body.notifications.map(({ id }) => id)).toEqual(
          allIds.slice(start, end)
        )
        expect(body.resultCount).toBe(15)
      }
    )

    test.each([
      'page=42949674',
      'page=85899346',
      'page=2147483647', // sfd-id-check: allow - int32 limit
      'size=-1&page=2',
      'size=2147483647&page=3' // sfd-id-check: allow - int32 limit
    ])(
      'should return 500 for %s, as the offset is negative',
      async (pageQuery) => {
        // act
        const { statusCode, body } = await get(`${query}&${pageQuery}`)

        // assert
        expect(statusCode).toBe(500)
        expect(body).toEqual(serverError)
      }
    )

    test('should return 50 messages by default', async () => {
      // arrange
      const busyPersonId = Object.keys(personIdToOrgIds).find(
        (id) => personIdToOrgIds[id].length > 10
      )
      const { body: all } = await get(`?personId=${busyPersonId}&size=0`)

      // act
      const { body } = await get(`?personId=${busyPersonId}`)

      // assert
      expect(all.notifications.length).toBeGreaterThan(50)
      expect(body.notifications).toEqual(all.notifications.slice(0, 50))
      expect(body.resultCount).toBe(all.notifications.length)
    })
  })

  describe('filter', () => {
    const query = `?personId=${staticPersonId}&organisationId=${staticOrganisationId}`
    const isArchived = ({ archivedAt }) => archivedAt !== null
    const isRead = ({ readAt }) => readAt !== null

    test.each([
      ['archived', isArchived],
      ['notArchived', (message) => !isArchived(message)],
      ['notArchivedRead', (message) => !isArchived(message) && isRead(message)],
      [
        'notArchivedNotRead',
        (message) => !isArchived(message) && !isRead(message)
      ],
      ['', () => true],
      ['NOTARCHIVED', (message) => !isArchived(message)],
      ['%20archived%20', isArchived],
      ['archived&filter=zzz', isArchived]
    ])('should return the messages matching "%s"', async (filter, matches) => {
      // arrange
      const { body: all } = await get(query)
      const expected = all.notifications.filter(matches)

      // act
      const { statusCode, body } = await get(`${query}&filter=${filter}`)

      // assert
      expect(statusCode).toBe(200)
      expect(body.notifications).toEqual(expected)
      expect(body.resultCount).toBe(expected.length)
    })

    test.each(['', 'archived', 'notArchivedRead'])(
      'should count read and unread messages that are not archived, whatever the filter ("%s")',
      async (filter) => {
        // arrange
        const { body: all } = await get(query)
        const current = all.notifications.filter(
          (message) => !isArchived(message)
        )

        // act
        const { body } = await get(`${query}&filter=${filter}`)

        // assert
        expect(body.readCount).toBe(current.filter(isRead).length)
        expect(body.unreadCount).toBe(
          current.filter((message) => !isRead(message)).length
        )
        expect(body.readCount + body.unreadCount).toBeLessThan(15)
      }
    )

    test('should have the archived messages set up for the person', async () => {
      // act
      const { body } = await get(`${query}&filter=archived`)

      // assert
      expect(body.resultCount).toBeGreaterThanOrEqual(5)
      expect(body.notifications).toContainEqual(
        expect.objectContaining({
          title: 'Static title',
          readAt: Date.parse('2020-01-31T18:01:30.000Z'),
          archivedAt: Date.parse('2020-03-31T18:01:30.000Z')
        })
      )
    })
  })

  test.each([
    ['', 400, badRequest],
    ['?personId', 400, badRequest],
    ['?personId=', 400, badRequest],
    [`?personId=&personId=${personId}`, 400, badRequest],
    [`?organisationId=${organisationId}`, 400, badRequest],
    ['?personId=&page=2147483647', 400, badRequest], // sfd-id-check: allow - int32 limit
    ['?filter=zzz', 400, badFilter],
    [`?personId=${personId}&filter=zzz`, 400, badFilter],
    [`?personId=${personId}&filter=%20`, 400, badFilter],
    [`?personId=${personId}&page=42949674&filter=zzz`, 400, badFilter],
    ['?personId=abc', 404, notFound],
    ['?personId=abc&filter=zzz', 404, notFound],
    ['?personId=&organisationId=abc', 404, notFound],
    ['?personId=1.5', 404, notFound],
    ['?personId=1e3', 404, notFound],
    ['?personId=-', 404, notFound],
    ['?personId=%201', 404, notFound],
    [`?personId=${personId}&organisationId=abc`, 404, notFound],
    [`?personId=${personId}&page=abc`, 404, notFound],
    [`?personId=${personId}&page=1.5`, 404, notFound],
    [`?personId=${personId}&page=2147483648`, 404, notFound], // sfd-id-check: allow - int32 limit
    [`?personId=${personId}&page=-2147483649`, 404, notFound], // sfd-id-check: allow - int32 limit
    [`?personId=${personId}&size=abc`, 404, notFound],
    [`?personId=${personId}&size=2147483648`, 404, notFound], // sfd-id-check: allow - int32 limit
    [`?personId=${'9'.repeat(127)}`, 500, serverError],
    [
      `?personId=${personId}&organisationId=${'9'.repeat(127)}`,
      500,
      serverError
    ]
  ])(
    'should reject "%s" with a %i',
    async (query, expectedStatus, expectedBody) => {
      // act
      const { statusCode, body } = await get(query)

      // assert
      expect(statusCode).toBe(expectedStatus)
      expect(body).toEqual(expectedBody)
    }
  )
})

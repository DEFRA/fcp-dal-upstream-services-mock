import { beforeAll, describe, expect, test } from 'vitest'
import Hapi from '@hapi/hapi'
import { authenticate } from '../../../../../src/routes/kits-v1/authenticate-data.js'
import { loadSchema } from '../../../../../src/utils/validatePayload.js'

describe('Fake Authenticate data', () => {
  let server, schema
  beforeAll(async () => {
    server = Hapi.server()
    server.route(authenticate)
    await Promise.all([
      server.initialize(),
      loadSchema('/routes/kits-v1/authenticate-schema.oas.yml').then(
        (s) => (schema = s)
      )
    ])
  })

  test('should return 204 if person found with no authenticate data set', async () => {
    const { statusCode } = await server.inject({
      method: 'GET',
      url: '/external-auth/security-answers/9111111400'
    })
    expect(statusCode).toBe(204)
  })

  test('should GET authenticate data conforming to the schema', async () => {
    const { result, statusCode } = await server.inject({
      method: 'GET',
      url: '/external-auth/security-answers/9111111200'
    })
    expect(statusCode).toBe(200)
    expect(result.customerReference).toBe('9111111200')
    expect(result).toConformToSchema(
      schema.paths['/external-auth/security-answers/{crn}'].get.responses['200']
        .content['application/json'].schema
    )
  })

  describe('POST /external-auth/security-answers/{crn}', () => {
    test('should save security answers that are then returned by GET', async () => {
      const { statusCode } = await server.inject({
        method: 'POST',
        url: '/external-auth/security-answers/9111111400',
        payload: {
          date: '2020-01-01',
          event: 'Graduation',
          location: 'London',
          email: 'a@b.com'
        }
      })
      expect(statusCode).toBe(200)

      const { result } = await server.inject({
        method: 'GET',
        url: '/external-auth/security-answers/9111111400'
      })
      expect(result).toEqual({
        customerReference: '9111111400',
        memorableDate: '2020-01-01',
        memorableEvent: 'Graduation',
        memorableLocation: 'London',
        lastUpdatedOn: expect.any(String)
      })
      expect(result).toConformToSchema(
        schema.paths['/external-auth/security-answers/{crn}'].get.responses[
          '200'
        ].content['application/json'].schema
      )
    })

    test('should save null for omitted answers', async () => {
      await server.inject({
        method: 'POST',
        url: '/external-auth/security-answers/9111111300',
        payload: { date: '2021-02-02' }
      })

      const { result } = await server.inject({
        method: 'GET',
        url: '/external-auth/security-answers/9111111300'
      })
      expect(result).toMatchObject({
        memorableDate: '2021-02-02',
        memorableEvent: null,
        memorableLocation: null
      })
    })

    test('should not reject a payload with unknown fields', async () => {
      const { statusCode } = await server.inject({
        method: 'POST',
        url: '/external-auth/security-answers/9111111100',
        payload: { date: '2020-01-01', unknown: 'field' }
      })
      expect(statusCode).toBe(200)
    })

    test.each([
      ['an empty body', undefined],
      ['a null body', 'null']
    ])('should return 500 for %s', async (_, payload) => {
      // arrange / act
      const { statusCode } = await server.inject({
        method: 'POST',
        url: '/external-auth/security-answers/9111111100',
        headers: { 'content-type': 'application/json' },
        payload
      })

      // assert
      expect(statusCode).toBe(500)
    })

    test.each([
      ['an array', '[]'],
      ['a string', '"x"'],
      ['a number', '5'],
      ['invalid json', '{'],
      ['an object answer', '{"email": {}}'],
      ['an array answer', '{"date": []}']
    ])(
      'should return 400 "Unable to process JSON" for %s',
      async (_, payload) => {
        // arrange / act
        const { statusCode, result } = await server.inject({
          method: 'POST',
          url: '/external-auth/security-answers/9111111100',
          headers: { 'content-type': 'application/json' },
          payload
        })

        // assert
        expect(statusCode).toBe(400)
        expect(result).toEqual({ code: 400, message: 'Unable to process JSON' })
      }
    )

    test('should save a number or boolean answer as text, a number as written', async () => {
      // arrange
      await server.inject({
        method: 'POST',
        url: '/external-auth/security-answers/9111111300',
        headers: { 'content-type': 'application/json' },
        payload: '{"date": 1.50, "event": true, "location": 1e3, "other": {}}'
      })

      // act
      const { result } = await server.inject({
        method: 'GET',
        url: '/external-auth/security-answers/9111111300'
      })

      // assert
      expect(result).toMatchObject({
        memorableDate: '1.50',
        memorableEvent: 'true',
        memorableLocation: '1e3'
      })
      expect(result.lastUpdatedOn).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/
      )
    })

    test.each([
      ['an object before a string', '{"date": {}, "date": "a"}', 400],
      ['a string before an object', '{"date": "a", "date": []}', 400],
      ['two strings', '{"date": "a", "date": "b"}', 200],
      [
        'an object in a field that is not an answer',
        '{"x": {"date": {}}, "date": "a"}',
        200
      ]
    ])(
      'for a repeated answer with %s, should return %s',
      async (_, payload, status) => {
        // arrange / act
        const { statusCode } = await server.inject({
          method: 'POST',
          url: '/external-auth/security-answers/9111111100',
          headers: { 'content-type': 'application/json' },
          payload
        })

        // assert
        expect(statusCode).toBe(status)
      }
    )

    test.each(['text/plain', 'text/json', 'application/json-seq'])(
      'should return 415 for a %s body',
      async (contentType) => {
        // arrange / act
        const { statusCode, result } = await server.inject({
          method: 'POST',
          url: '/external-auth/security-answers/9111111100',
          headers: { 'content-type': contentType },
          payload: '{"date": "2020-01-01"}'
        })

        // assert
        expect(statusCode).toBe(415)
        expect(result).toEqual({
          code: 415,
          message: 'HTTP 415 Unsupported Media Type'
        })
      }
    )

    test('should accept application/json in any case', async () => {
      // arrange / act
      const { statusCode } = await server.inject({
        method: 'POST',
        url: '/external-auth/security-answers/9111111100',
        headers: { 'content-type': 'Application/JSON; charset=utf-8' },
        payload: '{"date": "2020-01-01"}'
      })

      // assert
      expect(statusCode).toBe(200)
    })

    test.each([
      ['an unmappable body', 'application/json', '[]'],
      ['a null body', 'application/json', 'null'],
      ['a text/plain body', 'text/plain', '{}']
    ])(
      'should return 404 for an unknown CRN before checking %s',
      async (_, contentType, payload) => {
        // arrange / act
        const { statusCode } = await server.inject({
          method: 'POST',
          url: '/external-auth/security-answers/9999999999',
          headers: { 'content-type': contentType },
          payload
        })

        // assert
        expect(statusCode).toBe(404)
      }
    )

    test.each(['date', 'event', 'location'])(
      'should return 500 when %s is longer than 256 characters',
      async (field) => {
        const { statusCode } = await server.inject({
          method: 'POST',
          url: '/external-auth/security-answers/9111111100',
          payload: { [field]: 'a'.repeat(257) }
        })
        expect(statusCode).toBe(500)
      }
    )

    test('should save answers that are exactly 256 characters', async () => {
      const answer = 'a'.repeat(256)
      const { statusCode } = await server.inject({
        method: 'POST',
        url: '/external-auth/security-answers/9111111100',
        payload: { date: answer, event: answer, location: answer }
      })
      expect(statusCode).toBe(200)
    })

    test('should return 403 for an invalid CRN', async () => {
      const { statusCode } = await server.inject({
        method: 'POST',
        url: '/external-auth/security-answers/abc',
        payload: { date: '2020-01-01' }
      })
      expect(statusCode).toBe(403)
    })

    test('should return 404 for an unknown CRN', async () => {
      const { statusCode } = await server.inject({
        method: 'POST',
        url: '/external-auth/security-answers/9999999999',
        payload: { date: '2020-01-01' }
      })
      expect(statusCode).toBe(404)
    })
  })
})

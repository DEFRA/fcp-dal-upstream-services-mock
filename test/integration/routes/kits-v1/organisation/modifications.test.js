import { afterAll, beforeAll, describe, expect, test } from 'vitest'

describe('Changes to organisation data', () => {
  let mockServer
  const PROCESS_ENV = process.env

  beforeAll(async () => {
    process.env = { ...PROCESS_ENV }
    process.env.PORT = '0' // Set to any free port, so it can't clash with other test files
    const { startServer } = await import('../../../../../src/server.js')
    mockServer = await startServer()
  })
  afterAll(() => {
    process.env = PROCESS_ENV
    mockServer?.stop({ timeout: 0 })
  })

  describe('updateOrganisation', () => {
    const createOrgPayload = {
      legalStatus: {
        id: 102101
      },
      businessType: {
        id: 101422
      },
      address: {
        flatName: null,
        buildingNumberRange: null,
        buildingName: 'TEST HOUSE',
        street: null,
        city: 'TESTVILLE',
        county: null,
        postalCode: 'TE1 2ST',
        country: 'United Kingdom',
        uprn: '910000000002',
        dependentLocality: 'TESTHAM',
        doubleDependentLocality: null
      },
      name: 'test unique 123',
      email: 'test@test.com',
      landline: '01632960020',
      mobile: '07111222333',
      companiesHouseRegistrationNumber: null,
      charityCommissionRegistrationNumber: '12312312',
      businessReference: '9100000001',
      hasAdditionalBusinessActivities: true,
      taxRegistrationNumber: '123456789' // sfd-id-check: allow - tax registration number
    }

    test('should create a new organisation from data provided', async () => {
      const { statusCode, payload } = await mockServer.inject({
        method: 'POST',
        url: '/extapi/organisation/create/11111111',
        payload: createOrgPayload
      })
      expect(statusCode).toBe(200)
      expect(JSON.parse(payload)._data).toEqual(
        // snippet only, due to size of org object
        expect.objectContaining({
          id: 1000001,
          sbi: 880000001,
          ...createOrgPayload,
          legalStatus: {
            id: 102101,
            type: 'Not set'
          },
          businessType: {
            id: 101422,
            type: 'Not set'
          },
          address: expect.objectContaining(createOrgPayload.address)
        })
      )
    })

    test("should add the new organisation to the person's orgs", async () => {
      let { statusCode, payload } = await mockServer.inject({
        method: 'POST',
        url: '/extapi/organisation/create/11111111',
        payload: createOrgPayload
      })
      expect(statusCode).toBe(200)
      const { id, sbi } = JSON.parse(payload)._data

      ;({ statusCode, payload } = await mockServer.inject({
        method: 'GET',
        url: '/extapi/organisation/person/11111111/summary?search='
      }))
      expect(statusCode).toBe(200)
      expect(JSON.parse(payload)._data).toEqual(
        expect.arrayContaining([expect.objectContaining({ id, sbi })])
      )
    })

    test('should create an organisation for a person not yet in any organisation', async () => {
      // person 11111121 exists in static data but is not a customer of any organisation
      let { statusCode, payload } = await mockServer.inject({
        method: 'GET',
        url: '/extapi/organisation/person/11111121/summary?search='
      })
      expect(statusCode).toBe(200)
      expect(JSON.parse(payload)._data).toEqual([])
      ;({ statusCode, payload } = await mockServer.inject({
        method: 'POST',
        url: '/extapi/organisation/create/11111121',
        payload: createOrgPayload
      }))
      expect(statusCode).toBe(200)
      const { id, sbi } = JSON.parse(payload)._data

      ;({ statusCode, payload } = await mockServer.inject({
        method: 'GET',
        url: '/extapi/organisation/person/11111121/summary?search='
      }))
      expect(statusCode).toBe(200)
      expect(JSON.parse(payload)._data).toEqual([
        expect.objectContaining({ id, sbi })
      ])
    })

    test("should add the creating person to the organisation's people", async () => {
      let { statusCode, payload } = await mockServer.inject({
        method: 'POST',
        url: '/extapi/organisation/create/11111111',
        payload: createOrgPayload
      })
      expect(statusCode).toBe(200)
      ;({ statusCode, payload } = await mockServer.inject({
        method: 'GET',
        url: `/extapi/authorisation/organisation/${JSON.parse(payload)._data.id}`
      }))
      expect(statusCode).toBe(200)
      const people = JSON.parse(payload)._data
      expect(people).toHaveLength(1)
      expect(people[0].id).toEqual('11111111')
    })
  })

  describe('updateAdditionalOrganisationDetails', () => {
    test('should update all the additional details of an organisation', async () => {
      let { statusCode, payload } = await mockServer.inject({
        method: 'GET',
        url: '/extapi/organisation/111111111' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(200)
      const org = JSON.parse(payload)._data

      ;({ statusCode, payload } = await mockServer.inject({
        method: 'PUT',
        url: '/extapi/organisation/111111111/additional-business-details', // sfd-id-check: allow - organisation ID
        payload: {
          legalStatus: { id: 102108, type: 'some new value' },
          businessType: { id: 101404, type: 'some new value' },
          companiesHouseRegistrationNumber: 'NEW12345',
          charityCommissionRegistrationNumber: 'NEW1234567',
          dateStartedFarming: '2123-01-01'
        }
      }))
      expect(statusCode).toBe(204)
      expect(payload).toBe('')
      ;({ statusCode, payload } = await mockServer.inject({
        method: 'GET',
        url: '/extapi/organisation/111111111' // sfd-id-check: allow - organisation ID
      }))
      expect(statusCode).toBe(200)
      expect(JSON.parse(payload)._data).toEqual({
        ...org,
        legalStatus: { id: 102108, type: 'some new value' },
        businessType: { id: 101404, type: 'some new value' },
        companiesHouseRegistrationNumber: 'NEW12345',
        charityCommissionRegistrationNumber: 'NEW1234567',
        dateStartedFarming: new Date('2123-01-01T00:00:00.000Z').getTime()
      })
    })

    test('should partially update the additional details of an organisation', async () => {
      let { statusCode, payload } = await mockServer.inject({
        method: 'GET',
        url: '/extapi/organisation/111111111' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(200)
      const org = JSON.parse(payload)._data

      ;({ statusCode, payload } = await mockServer.inject({
        method: 'PUT',
        url: '/extapi/organisation/111111111/additional-business-details', // sfd-id-check: allow - organisation ID
        payload: { legalStatus: { id: 102108 }, businessType: { id: 101404 } }
      }))
      expect(statusCode).toBe(204)
      expect(payload).toBe('')
      ;({ statusCode, payload } = await mockServer.inject({
        method: 'GET',
        url: '/extapi/organisation/111111111' // sfd-id-check: allow - organisation ID
      }))
      expect(statusCode).toBe(200)
      expect(JSON.parse(payload)._data).toEqual({
        ...org,
        legalStatus: { id: 102108, type: 'Set from reference data' },
        businessType: { id: 101404, type: 'Set from reference data' },
        companiesHouseRegistrationNumber: null,
        charityCommissionRegistrationNumber: null,
        dateStartedFarming: null
      })
    })
  })
})

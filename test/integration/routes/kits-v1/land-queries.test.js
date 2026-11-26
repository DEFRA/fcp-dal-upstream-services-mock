import Hapi from '@hapi/hapi'
import { emulateUpstreamErrors } from '../../../../src/common/helpers/fail-action.js'
import { gridReference } from '../../../../src/factories/land/grid-reference.js'
import { land } from '../../../../src/routes/kits-v1/land.js'
import { loadSchema } from '../../../../src/utils/validatePayload.js'

describe('Land routes', () => {
  let server, schema
  beforeAll(async () => {
    server = Hapi.server()
    server.route(land)
    server.ext('onPreResponse', emulateUpstreamErrors)
    await Promise.all([
      server.initialize(),
      loadSchema('/routes/kits-v1/land-schema.oas.yml').then(
        (s) => (schema = s)
      )
    ])
  })

  describe('for parcels by date', () => {
    test('should return static data when defined in id-lookups for the organisation', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/parcels/historic/01-Jan-25' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(200)
      expect(result).toConformToSchema(
        schema.paths[
          '/lms/organisation/{organisationId}/parcels/historic/{historicDate}'
        ].get.responses[200].content['application/json'].schema
      )
      expect(result).toEqual(
        expect.arrayContaining([
          // check some of the static data is returned
          expect.objectContaining({ parcelId: '9466', sheetId: 'SS7607' }),
          expect.objectContaining({ parcelId: '6493', sheetId: 'NY9487' })
        ])
      )
      expect(result.length).toEqual(2)
    })

    test('should return faked data when NOT defined in id-lookups for the organisation', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/222222222/parcels/historic/01-Jan-25' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(200)
      expect(result).toConformToSchema(
        schema.paths[
          '/lms/organisation/{organisationId}/parcels/historic/{historicDate}'
        ].get.responses[200].content['application/json'].schema
      )
      expect(result.length).toBeGreaterThan(0)
    })

    test('should return 403 if organisationId is not numeric', async () => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/nonexistent/parcels/historic/01-Jan-25'
      })
      expect(statusCode).toBe(403)
    })

    test('should return 404 if organisationId overflows a Java Long', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/9223372036854775808/parcels/historic/01-Jan-25'
      })
      expect(statusCode).toBe(404)
      expect(result).toEqual({ code: 404, message: 'HTTP 404 Not Found' })
    })

    test('should return 403 if supplied historicDate is badly formed', async () => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/parcels/historic/invalid' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(403)
    })

    test.each([['00-AAA-00'], ['00-jul-24'], ['99-Jul-24']])(
      'should return 500 if historicDate matches the pattern but cannot be parsed (%s)',
      async (historicDate) => {
        const { result, statusCode } = await server.inject({
          method: 'GET',
          url: `/lms/organisation/111111111/parcels/historic/${historicDate}` // sfd-id-check: allow - organisation ID
        })
        expect(statusCode).toBe(500)
        expect(result).toEqual({
          code: 500,
          message: expect.stringMatching(
            /^There was an error processing your request\. It has been logged \(ID [0-9a-f]{16}\)\.$/
          )
        })
      }
    )

    test('should not return data where land is defined AND empty in id-lookups for the organisation', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/100000000/parcels/historic/01-Jan-25' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(200)
      expect(result).toEqual([])
    })
  })

  describe('for parcel details by date', () => {
    test('should return data for valid request', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/parcel-details/historic/01-Jan-25' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(200)
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ parcelId: '9466', sheetId: 'SS7607' }),
          expect.objectContaining({ parcelId: '6493', sheetId: 'NY9487' })
        ])
      )
    })

    test('should return 403 if organisationId is not numeric', async () => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/nonexistent/parcel-details/historic/01-Jan-25'
      })
      expect(statusCode).toBe(403)
    })

    test('should return 403 if historicDate is invalid', async () => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/parcel-details/historic/invalid' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(403)
    })
  })

  describe('for land covers of sheet & parcel by date', () => {
    test('should return data with geometries omitted by default', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/parcel/sheet-id/SS7607/parcel-id/9466/historic/01-Mar-25/land-covers' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(200)
      expect(result).toEqual({
        type: 'FeatureCollection',
        features: expect.arrayContaining([
          {
            id: 11769295,
            properties: {
              area: '10270.38',
              code: '110',
              name: 'Arable Land',
              isBpsEligible: 'true'
            },
            type: 'Feature',
            geometry: null
          }
        ])
      })
    })

    test('should return data with geometries included when requested', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/parcel/sheet-id/SS7607/parcel-id/9466/historic/01-Mar-25/land-covers?includeGeometries=true' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(200)
      expect(result).toEqual({
        type: 'FeatureCollection',
        features: expect.arrayContaining([
          {
            id: 11769295,
            properties: {
              area: '10270.38',
              code: '110',
              name: 'Arable Land',
              isBpsEligible: 'true'
            },
            type: 'Feature',
            geometry: {
              type: 'Polygon',
              coordinates: [
                expect.arrayContaining([
                  [584044.322, 153111.4379],
                  [584045.3479, 153109.8575],
                  [584046.3171, 153108.6014],
                  [584047.2868, 153107.1687],
                  [584048.2641, 153105.7628]
                ])
              ]
            }
          }
        ])
      })
    })

    test('should return 403 if organisationId is not numeric', async () => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/nonexistent/parcel/sheet-id/SS7607/parcel-id/9466/historic/01-Mar-25/land-covers'
      })
      expect(statusCode).toBe(403)
    })

    test('should return 200 even if organisationId overflows a Java Long (upstream never parses it)', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/9223372036854775808/parcel/sheet-id/SS7607/parcel-id/9466/historic/01-Mar-25/land-covers'
      })
      expect(statusCode).toBe(200)
      expect(result.type).toBe('FeatureCollection')
    })

    test('should return 403 if historicDate is badly formed', async () => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/parcel/sheet-id/SS7607/parcel-id/9466/historic/invalid/land-covers' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(403)
    })

    test('should return 500 if historicDate matches the pattern but cannot be parsed', async () => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/parcel/sheet-id/SS7607/parcel-id/9466/historic/00-AAA-00/land-covers' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(500)
    })

    test('should treat includeGeometries=null as false', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/parcel/sheet-id/SS7607/parcel-id/9466/historic/01-Mar-25/land-covers?includeGeometries=null' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(200)
      expect(result.features[0].geometry).toBeNull()
    })

    test('should treat any unrecognised includeGeometries value as false', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/parcel/sheet-id/SS7607/parcel-id/9466/historic/01-Mar-25/land-covers?includeGeometries=foo' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(200)
      expect(result.features[0].geometry).toBeNull()
    })
  })

  describe('for covers summary by date', () => {
    test('should return data', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/covers-summary/historic/01-Jan-25' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(200)
      expect(result).toEqual([
        {
          code: '110',
          name: 'Arable Land',
          area: 10270.38
        },
        {
          code: '130',
          name: 'Permanent Grassland',
          area: 0
        },
        {
          code: '140',
          name: 'Permanent Crops',
          area: 0
        }
      ])
    })

    test('should throw error if org does not exist', async () => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/999999999/covers-summary/historic/01-Jan-25' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(500)
    })

    test('should return 403 if organisationId is not numeric', async () => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/nonexistent/covers-summary/historic/01-Jan-25'
      })
      expect(statusCode).toBe(403)
    })

    test('should return 403 if historicDate is invalid', async () => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/covers-summary/historic/invalid' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(403)
    })
  })

  describe('for geometries by bounding box', () => {
    test('should return data', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/geometries?bbox=0,0,0,0' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(200)
      expect(result).toEqual({
        features: expect.arrayContaining([
          expect.objectContaining({
            id: 7386091,
            type: 'Feature',
            properties: {
              sheetId: 'SS7607',
              parcelId: '9466',
              area: '10270.39',
              pendingDigitisation: 'false'
            },
            geometry: expect.objectContaining({ type: 'Polygon' })
          })
        ])
      })
    })

    test.each([
      ['nonexistent'],
      ['0.0'],
      ['1e5'],
      ['0x10'],
      ['-5'],
      ['99999999999999999999']
    ])(
      'should return 403 if organisationId is not 1-19 digits (%s)',
      async (organisationId) => {
        const { statusCode } = await server.inject({
          method: 'GET',
          url: `/lms/organisation/${organisationId}/geometries?bbox=0,0,0,0`
        })
        expect(statusCode).toBe(403)
      }
    )

    test('should return 404 if organisationId overflows a Java Long', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/9223372036854775808/geometries?bbox=0,0,0,0'
      })
      expect(statusCode).toBe(404)
      expect(result).toEqual({ code: 404, message: 'HTTP 404 Not Found' })
    })

    test('should return 400 if bounding box is missing', async () => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/geometries' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(400)
    })

    test('should return 400 if bounding box is empty', async () => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/geometries?bbox=' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(400)
    })

    test.each([
      ['too few coordinates', '1,1,1'],
      ['too many coordinates', '1,1,1,1,1'],
      ['non-numeric coordinates', 'a,b,c,d']
    ])(
      'should return 404 if bounding box has %s (%s)',
      async (_description, bbox) => {
        const { statusCode } = await server.inject({
          method: 'GET',
          url: `/lms/organisation/111111111/geometries?bbox=${bbox}` // sfd-id-check: allow - organisation ID
        })
        expect(statusCode).toBe(404)
      }
    )

    test('should return data if bounding box contains signed/leading-zero coordinates', async () => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/geometries?bbox=-1.5,%2B2.0,1,00.1' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(200)
    })

    describe('filtered by group', () => {
      // Org 111111111's parcels have sheetIds SS7607 (7386091) and NY9487 (7386092)
      const parcelIdsForGroup = async (group) => {
        const { result, statusCode } = await server.inject({
          method: 'GET',
          url: `/lms/organisation/111111111/geometries?bbox=0,0,0,0&group=${group}` // sfd-id-check: allow - organisation ID
        })
        expect(statusCode).toBe(200)
        return result.features.map(({ id }) => id)
      }

      test.each([
        ['100 km', 'SS', [7386091]],
        ['10 km', 'SS70', [7386091]],
        ['1 km', 'SS7607', [7386091]],
        ['10 km', 'NY98', [7386092]]
      ])(
        'should return only the parcels whose sheet lies in a %s square (%s)',
        async (_size, group, expectedIds) => {
          expect(await parcelIdsForGroup(group)).toEqual(expectedIds)
        }
      )

      test.each([
        ['a grid square with no parcels', 'TQ38'],
        ['a different 10 km square that shares the sheetId prefix', 'SS76'],
        ['an odd-length reference', 'SS7'],
        ['a finer reference than a sheet', 'SS760071'],
        ['lower-case letters', 'ss70'],
        ['an invalid reference', 'not-a-group']
      ])(
        'should return no parcels for %s (%s)',
        async (_description, group) => {
          expect(await parcelIdsForGroup(group)).toEqual([])
        }
      )

      test('should return every parcel when group is empty', async () => {
        expect(await parcelIdsForGroup('')).toEqual([7386091, 7386092])
      })

      test('should use the first value when group is repeated', async () => {
        const { result } = await server.inject({
          method: 'GET',
          url: '/lms/organisation/111111111/geometries?bbox=0,0,0,0&group=NY98&group=SS70' // sfd-id-check: allow - organisation ID
        })
        expect(result.features.map(({ id }) => id)).toEqual([7386092])
      })

      test('should still require a bounding box', async () => {
        const { statusCode } = await server.inject({
          method: 'GET',
          url: '/lms/organisation/111111111/geometries?group=SS70' // sfd-id-check: allow - organisation ID
        })
        expect(statusCode).toBe(400)
      })
    })
  })

  describe('for parcel centroids', () => {
    // Org 111111111's parcels have sheetIds SS7607 and NY9487
    const centroidsUrl = (query = '') =>
      `/lms/organisation/111111111/centroids${query}` // sfd-id-check: allow - organisation ID

    test('should return a point inside each parcel, in the same order as the geometries', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: centroidsUrl()
      })
      expect(statusCode).toBe(200)
      expect(result).toConformToSchema(
        schema.paths['/lms/organisation/{organisationId}/centroids'].get
          .responses[200].content['application/json'].schema
      )
      expect(result).toEqual([
        { x: 276943.6521, y: 107664.604 },
        { x: 394642.2243, y: 587938.2279 }
      ])
    })

    test.each([
      ['SS', [{ x: 276943.6521, y: 107664.604 }]],
      ['SS70', [{ x: 276943.6521, y: 107664.604 }]],
      ['SS7607', [{ x: 276943.6521, y: 107664.604 }]],
      ['NY98', [{ x: 394642.2243, y: 587938.2279 }]],
      ['TQ38', []]
    ])(
      'should return only the centroids of parcels whose sheet lies in %s',
      async (group, expected) => {
        const { result, statusCode } = await server.inject({
          method: 'GET',
          url: centroidsUrl(`?group=${group}`)
        })
        expect(statusCode).toBe(200)
        expect(result).toEqual(expected)
      }
    )

    test("should place each centroid in its parcel's own sheet", async () => {
      const { result: geometries } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/geometries?bbox=0,0,0,0' // sfd-id-check: allow - organisation ID
      })
      const { result: centroids } = await server.inject({
        method: 'GET',
        url: centroidsUrl()
      })
      const sheetOf = ({ x, y }) => gridReference(x, y, 2)
      expect(centroids.map(sheetOf)).toEqual(
        geometries.features.map(({ properties }) => properties.sheetId)
      )
    })

    test('should return an empty array for an organisation with no land', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/123/centroids'
      })
      expect(statusCode).toBe(200)
      expect(result).toEqual([])
    })

    test.each([['nonexistent'], ['0.0'], ['-5'], ['99999999999999999999']])(
      'should return 403 if organisationId is not 1-19 digits (%s)',
      async (organisationId) => {
        const { statusCode } = await server.inject({
          method: 'GET',
          url: `/lms/organisation/${organisationId}/centroids`
        })
        expect(statusCode).toBe(403)
      }
    )

    test('should return 404 if organisationId overflows a Java Long', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/9223372036854775808/centroids'
      })
      expect(statusCode).toBe(404)
      expect(result).toEqual({ code: 404, message: 'HTTP 404 Not Found' })
    })
  })
})

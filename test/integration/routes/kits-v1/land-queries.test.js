import { beforeAll, describe, expect, test } from 'vitest'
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

    test('should use the first value when includeGeometries is repeated', async () => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/lms/organisation/111111111/parcel/sheet-id/SS7607/parcel-id/9466/historic/01-Mar-25/land-covers?includeGeometries=true&includeGeometries=false' // sfd-id-check: allow - organisation ID
      })
      expect(statusCode).toBe(200)
      expect(result.features.length).toBeGreaterThan(0)
      expect(result.features.every(({ geometry }) => geometry !== null)).toBe(
        true
      )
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
        type: 'FeatureCollection',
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

    describe('filtered by bounding box', () => {
      // Org 111111111's parcels (EPSG:27700): (sfd-id-check: allow - organisation ID)
      //   7386091 (SS7607): extent 276904.2544,107612.2316,276990.727,107722.9364,
      //                     centroid 276943.65211583,107664.60404151
      //   7386092 (NY9487): extent 394484.5423,587603.2187,394836.9174,588310.873,
      //                     centroid 394642.22426338,587938.22792068
      const CENTROID_X = '276943.65211583'
      const parcelIdsForBbox = async (bbox, query = '') => {
        const { result, statusCode } = await server.inject({
          method: 'GET',
          url: `/lms/organisation/111111111/geometries?bbox=${bbox}${query}` // sfd-id-check: allow - organisation ID
        })
        expect(statusCode).toBe(200)
        return result.features.map(({ id }) => id)
      }

      test.each([
        ['every parcel for 0,0,0,0', '0,0,0,0', [7386091, 7386092]],
        [
          'every parcel for the whole grid',
          '0,0,700000,1300000',
          [7386091, 7386092]
        ],
        ['a parcel inside the box', '276000,107000,277000,108000', [7386091]],
        [
          'a parcel whose centroid is in the box',
          '276940,107660,277000,108000',
          [7386091]
        ],
        [
          'a box around the centroid, inside a parcel',
          '276940,107660,276950,107670',
          [7386091]
        ],
        [
          'the 10 km square containing a parcel',
          '390000,580000,400000,590000',
          [7386092]
        ],
        [
          'a centroid on the left edge',
          `${CENTROID_X},107000,277000,108000`,
          [7386091]
        ],
        [
          'no parcels for a centroid on the right edge',
          `276000,107000,${CENTROID_X},108000`,
          []
        ],
        [
          'no parcels for a box overlapping a parcel but not its centroid',
          '276950,107700,277000,108000',
          []
        ],
        [
          'no parcels for a box next to a parcel',
          '277000,107000,278000,108000',
          []
        ],
        ['no parcels for a box with no land', '500000,100000,600000,200000', []]
      ])('should return %s', async (_description, bbox, expectedIds) => {
        expect(await parcelIdsForBbox(bbox)).toEqual(expectedIds)
      })

      test('should apply the group as well as the bounding box', async () => {
        const bbox = '0,0,700000,1300000'
        expect(await parcelIdsForBbox(bbox, '&group=NY')).toEqual([7386092])
        expect(
          await parcelIdsForBbox('276000,107000,277000,108000', '&group=NY')
        ).toEqual([])
      })
    })

    describe('filtered by group', () => {
      // Org 111111111's parcels have sheetIds SS7607 (7386091) and NY9487 (7386092) (sfd-id-check: allow - organisation ID)
      const parcelIdsForGroup = async (group) => {
        const { result, statusCode } = await server.inject({
          method: 'GET',
          url: `/lms/organisation/111111111/geometries?bbox=0,0,0,0&group=${group}` // sfd-id-check: allow - organisation ID
        })
        expect(statusCode).toBe(200)
        return result.features.map(({ id }) => id)
      }

      test.each([
        ['SS', [7386091]],
        ['SS7', [7386091]],
        ['SS76', [7386091]],
        ['SS760', [7386091]],
        ['SS7607', [7386091]],
        ['NY94', [7386092]]
      ])(
        'should return only the parcels whose sheetId starts with %s',
        async (group, expectedIds) => {
          expect(await parcelIdsForGroup(group)).toEqual(expectedIds)
        }
      )

      test.each([
        ['a prefix no sheetId starts with', 'TQ38'],
        ['the 10 km grid square containing the sheet', 'SS70'],
        ['a longer reference than a sheetId', 'SS760071'],
        ['lower-case letters', 'ss76'],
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
          url: '/lms/organisation/111111111/geometries?bbox=0,0,0,0&group=NY94&group=SS76' // sfd-id-check: allow - organisation ID
        })
        expect(result.features.map(({ id }) => id)).toEqual([7386092])
      })

      test('should use the first value when bbox is repeated', async () => {
        const { result, statusCode } = await server.inject({
          method: 'GET',
          url: '/lms/organisation/111111111/geometries?bbox=276000,107000,277000,108000&bbox=0,0,0,0' // sfd-id-check: allow - organisation ID
        })
        expect(statusCode).toBe(200)
        expect(result.features.map(({ id }) => id)).toEqual([7386091])
      })

      test('should still require a bounding box', async () => {
        const { statusCode } = await server.inject({
          method: 'GET',
          url: '/lms/organisation/111111111/geometries?group=SS76' // sfd-id-check: allow - organisation ID
        })
        expect(statusCode).toBe(400)
      })
    })
  })

  describe('for group centroids', () => {
    // Org 111111111's parcels have sheetIds SS7607 and NY9487 (sfd-id-check: allow - organisation ID)
    const groupsUrl = (
      query = '',
      organisationId = '111111111' // sfd-id-check: allow - organisation ID
    ) => `/lms/organisation/${organisationId}/centroids/groups${query}`

    const getGroups = async (query, organisationId) => {
      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: groupsUrl(query, organisationId)
      })
      expect(statusCode).toBe(200)
      return result
    }

    // Each parcel's centroid, which is rounded to 8 decimal places
    const ss7607 = [276943.65211583, 107664.60404151]
    const ny9487 = [394642.22426338, 587938.22792068]
    const groupFeature = (groupId, coordinates, featureCount) => ({
      groupId,
      type: 'Feature',
      geometry: { type: 'Point', coordinates },
      properties: { featureCount }
    })

    test('should group parcels by the first 3 characters of their sheetId by default', async () => {
      const result = await getGroups()
      expect(result).toConformToSchema(
        schema.paths['/lms/organisation/{organisationId}/centroids/groups'].get
          .responses[200].content['application/json'].schema
      )
      expect(result).toEqual({
        features: [
          groupFeature('NY9', ny9487, '1'),
          groupFeature('SS7', ss7607, '1')
        ]
      })
    })

    test.each([
      ['1', ['N', 'S']],
      ['2', ['NY', 'SS']],
      ['4', ['NY94', 'SS76']],
      ['6', ['NY9487', 'SS7607']],
      ['7', ['NY9487', 'SS7607']],
      ['%2B6', ['NY9487', 'SS7607']],
      ['', ['NY9', 'SS7']],
      ['+', ['NY9', 'SS7']],
      ['%20%20', ['NY9', 'SS7']]
    ])(
      'should group by sheetId prefix for groupSize %s',
      async (groupSize, ids) => {
        const { features } = await getGroups(`?groupSize=${groupSize}`)
        expect(features.map(({ groupId }) => groupId)).toEqual(ids)
      }
    )

    test("should place each group at the average of its parcels' centroids", async () => {
      // Org 3010006 has two parcels in TL and one in NY
      const organisationId = '3010006' // sfd-id-check: allow - organisation ID
      const { result: geometries } = await server.inject({
        method: 'GET',
        url: `/lms/organisation/${organisationId}/geometries?bbox=0,0,0,0`
      })
      const { result: centroids } = await server.inject({
        method: 'GET',
        url: `/lms/organisation/${organisationId}/centroids`
      })
      // /centroids is in the same order as /geometries
      const inTL = centroids.filter((_, i) =>
        geometries.features[i].properties.sheetId.startsWith('TL')
      )
      expect(inTL).toHaveLength(2)

      const { features } = await getGroups('?groupSize=2', organisationId)
      const tl = features.find(({ groupId }) => groupId === 'TL')
      expect(tl.properties.featureCount).toBe('2')
      const [x, y] = tl.geometry.coordinates
      expect(x).toBeCloseTo((inTL[0].x + inTL[1].x) / 2, 3)
      expect(y).toBeCloseTo((inTL[0].y + inTL[1].y) / 2, 3)
      expect(
        features.reduce(
          (total, { properties }) => total + Number(properties.featureCount),
          0
        )
      ).toBe(centroids.length)
    })

    test('should return no features for an organisation with no land', async () => {
      expect(await getGroups('', '123')).toEqual({ features: [] })
    })

    test.each([
      ['abc'],
      ['1.5'],
      ['1e2'],
      ['2147483648'], // sfd-id-check: allow - Java int overflow, not a CRN
      ['+1'],
      ['+2'],
      ['%201'],
      ['1+']
    ])(
      'should return 404 if groupSize is not a Java int (%s)',
      async (groupSize) => {
        const { result, statusCode } = await server.inject({
          method: 'GET',
          url: groupsUrl(`?groupSize=${groupSize}`)
        })
        expect(statusCode).toBe(404)
        expect(result).toEqual({ code: 404, message: 'HTTP 404 Not Found' })
      }
    )

    test.each([
      ['0', '111111111'], // sfd-id-check: allow - organisation ID
      ['-1', '111111111'], // sfd-id-check: allow - organisation ID
      ['-2147483648', '111111111'], // sfd-id-check: allow - organisation ID
      ['0', '123']
    ])(
      'should return a single null feature if groupSize is less than 1 (%s, org %s)',
      async (groupSize, organisationId) => {
        const result = await getGroups(
          `?groupSize=${groupSize}`,
          organisationId
        )
        expect(result).toConformToSchema(
          schema.paths['/lms/organisation/{organisationId}/centroids/groups']
            .get.responses[200].content['application/json'].schema
        )
        expect(result).toEqual({ type: 'FeatureCollection', features: [null] })
      }
    )

    test.each([['nonexistent'], ['0.0'], ['-5'], ['99999999999999999999']])(
      'should return 403 if organisationId is not 1-19 digits (%s)',
      async (organisationId) => {
        const { statusCode } = await server.inject({
          method: 'GET',
          url: groupsUrl('', organisationId)
        })
        expect(statusCode).toBe(403)
      }
    )

    test('should return 404 if organisationId overflows a Java Long', async () => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: groupsUrl('', '9223372036854775808')
      })
      expect(statusCode).toBe(404)
    })
  })

  describe('for parcel centroids', () => {
    // Org 111111111's parcels have sheetIds SS7607 and NY9487 (sfd-id-check: allow - organisation ID)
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
        { x: 276943.65211583, y: 107664.60404151 },
        { x: 394642.22426338, y: 587938.22792068 }
      ])
    })

    test.each([
      ['SS', [{ x: 276943.65211583, y: 107664.60404151 }]],
      ['SS76', [{ x: 276943.65211583, y: 107664.60404151 }]],
      ['SS7607', [{ x: 276943.65211583, y: 107664.60404151 }]],
      ['NY94', [{ x: 394642.22426338, y: 587938.22792068 }]],
      ['SS70', []]
    ])(
      'should return only the centroids of parcels whose sheetId starts with %s',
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

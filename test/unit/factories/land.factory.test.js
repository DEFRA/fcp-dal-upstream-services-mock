import { describe, expect, test, vi } from 'vitest'
import {
  retrieveGroupCentroids,
  retrieveParcelCentroids,
  retrieveParcelGeometries
} from '../../../src/factories/land/land.factory.js'

const square = (x, y, size) => [
  [x, y],
  [x + size, y],
  [x + size, y + size],
  [x, y + size],
  [x, y]
]

// One parcel with a geometry in SS7607 and one with none
vi.mock('../../../src/factories/common-land.js', () => ({
  getLandParcels: () => [
    {
      id: 1,
      properties: { sheetId: 'SS7607', parcelId: '1515', area: 1 },
      geometry: { type: 'Polygon', coordinates: [square(276100, 107100, 100)] }
    },
    {
      id: 2,
      properties: { sheetId: 'SS7607', parcelId: '9999', area: 1 },
      geometry: null
    }
  ]
}))

const ORG_ID = '111111111' // sfd-id-check: allow - organisation ID

describe('a parcel with no geometry', () => {
  test('should be left out of the centroids', () => {
    expect(retrieveParcelCentroids(ORG_ID)).toEqual([{ x: 276150, y: 107150 }])
  })

  test('should not be counted in the group centroids', () => {
    const { features } = retrieveGroupCentroids(ORG_ID, { groupSize: 2 })
    expect(features).toHaveLength(1)
    expect(features[0].properties.featureCount).toBe('1')
  })

  test('should be in no bbox', () => {
    const { features } = retrieveParcelGeometries(ORG_ID, {
      bbox: [0, 0, 700000, 1300000]
    })
    expect(features.map(({ id }) => id)).toEqual([1])
  })

  test('should still be returned for the 0,0,0,0 bbox', () => {
    const { features } = retrieveParcelGeometries(ORG_ID, {
      bbox: [0, 0, 0, 0]
    })
    expect(features.map(({ id }) => id)).toEqual([1, 2])
  })
})

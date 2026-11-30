import { getLandParcels } from '../../../src/factories/common-land.js'
import { safeSeed } from '../../../src/factories/common.js'

// An org ID that isn't in the id-lookups, so its parcels are generated
const GENERATED_ORG_ID = '5999999'

describe('getLandParcels', () => {
  test('should give every parcel a different geometry and parcel reference', () => {
    safeSeed(GENERATED_ORG_ID)
    const parcels = getLandParcels(
      GENERATED_ORG_ID,
      Array.from({ length: 327 })
    )
    expect(new Set(parcels.map(({ geometry }) => geometry)).size).toBe(327)
    const references = parcels.map(
      ({ properties }) => `${properties.sheetId} ${properties.parcelId}`
    )
    expect(new Set(references).size).toBe(327)
  })

  test('should throw when there are more parcels than geometries', () => {
    expect(() =>
      getLandParcels(GENERATED_ORG_ID, Array.from({ length: 328 }))
    ).toThrow("Can't give 328 parcels distinct geometries")
  })
})

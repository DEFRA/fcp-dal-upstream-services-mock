import { describe, expect, test } from 'vitest'
import { getLandParcels } from '../../../src/factories/common-land.js'
import { safeSeed } from '../../../src/factories/common.js'
import { parcelReference } from '../../../src/factories/land/grid-reference.js'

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

  test("should take the parcel reference from the geometry when it isn't overridden", () => {
    const [parcel] = getLandParcels(GENERATED_ORG_ID, [{}])
    expect(parcel.properties).toMatchObject(parcelReference(parcel.geometry))
  })

  test('should keep both overridden values', () => {
    const [parcel] = getLandParcels(GENERATED_ORG_ID, [
      { properties: { sheetId: 'SS7607', parcelId: '1234' } }
    ])
    expect(parcel.properties).toMatchObject({
      sheetId: 'SS7607',
      parcelId: '1234'
    })
  })

  test.each([
    ['sheetId', { sheetId: 'AB1234' }],
    ['parcelId', { parcelId: '1234' }]
  ])(
    "should not mix an overridden %s with half of the geometry's reference",
    (_name, override) => {
      const [parcel] = getLandParcels(GENERATED_ORG_ID, [
        { properties: override }
      ])
      const fromGeometry = parcelReference(parcel.geometry)
      expect(parcel.properties).toMatchObject(override)
      expect(parcel.properties.sheetId).not.toBe(fromGeometry.sheetId)
      expect(parcel.properties.parcelId).not.toBe(fromGeometry.parcelId)
    }
  )

  test('should allow a parcel to be overridden to have no geometry', () => {
    const [parcel] = getLandParcels(GENERATED_ORG_ID, [{ geometry: null }])
    expect(parcel.geometry).toBeNull()
    expect(parcel.properties.sheetId).toMatch(/^[A-Z]{6}$/)
  })

  test('should throw when there are more parcels than geometries', () => {
    expect(() =>
      getLandParcels(GENERATED_ORG_ID, Array.from({ length: 328 }))
    ).toThrow("Can't give 328 parcels distinct geometries")
  })
})

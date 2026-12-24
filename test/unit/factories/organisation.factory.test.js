import { describe, expect, test } from 'vitest'
import { orgIdLookup } from '../../../src/factories/id-lookups.js'
import { retrieveOrganisation } from '../../../src/factories/organisation/organisation.factory.js'
import {
  businessTypes,
  legalStatuses
} from '../../../src/routes/kits-v1/reference-data.js'

describe('generated organisations', () => {
  const organisations = Object.keys(orgIdLookup).map(retrieveOrganisation)

  test.each([
    ['businessType', businessTypes],
    ['legalStatus', legalStatuses]
  ])('should have a %s from the reference data', (field, referenceData) => {
    const values = organisations.map((org) => org[field])

    values.forEach((value) => expect(referenceData).toContainEqual(value))
    expect(new Set(values.map(({ id }) => id)).size).toBeGreaterThan(1)
  })
})

import { beforeAll, describe, expect, test } from 'vitest'
import Hapi from '@hapi/hapi'
import { sitiagri } from '../../../../../src/routes/kits-v1/siti-agri.js'
import { loadSchema } from '../../../../../src/utils/validatePayload.js'

describe('Fake Land Use data', () => {
  let server, schema
  beforeAll(async () => {
    server = Hapi.server()
    server.route(sitiagri)
    await Promise.all([
      server.initialize(),
      loadSchema('/routes/kits-v1/siti-agri-schema.oas.yml').then(
        (s) =>
          (schema =
            s.paths[
              '/SitiAgriApi/cv/landUseByBusinessParcel/sheet/{sheet}/parcel/{parcel}/sbi/{sbi}/list'
            ].get.responses['200'].content['application/json'].schema)
      )
    ])
  })

  test('should GET fake Land Use data conforming to the schema', async () => {
    const { result, statusCode } = await server.inject({
      method: 'GET',
      url: '/SitiAgriApi/cv/landUseByBusinessParcel/sheet/SS7607/parcel/9466/sbi/822222222/list'
    })

    expect(statusCode).toBe(200)
    expect(result).toConformToSchema(schema)
    expect(result.data.length).toBeGreaterThan(0)
    expect(result.data.every((landUse) => landUse.sbi === '822222222')).toBe(
      true
    )
  })

  test('should GET Land Use data with overrides defined in the id-lookups', async () => {
    const { result, statusCode } = await server.inject({
      method: 'GET',
      url: '/SitiAgriApi/cv/landUseByBusinessParcel/sheet/SS7607/parcel/9466/sbi/811111111/list'
    })

    expect(statusCode).toBe(200)
    expect(result).toConformToSchema(schema)
    // every() is true for an empty array, so check there's data first
    expect(result.data.length).toBeGreaterThan(0)
    expect(result.data.every((landUse) => landUse.sbi === '811111111')).toBe(
      true
    )
    expect(result.data.every((landUse) => landUse.lu_code === 'WO25')).toBe(
      true
    )
  })

  test('should GET no land use data', async () => {
    const { result, statusCode } = await server.inject({
      method: 'GET',
      url: '/SitiAgriApi/cv/landUseByBusinessParcel/sheet/SS7607/parcel/9466/sbi/800000000/list'
    })

    expect(statusCode).toBe(200)
    expect(result).toConformToSchema(schema)
    expect(result.data.length).toBe(0)
  })

  test('should GET same fake generated land use data', async () => {
    const { result, statusCode } = await server.inject({
      method: 'GET',
      url: '/SitiAgriApi/cv/landUseByBusinessParcel/sheet/SS7607/parcel/9466/sbi/822222222/list'
    })

    expect(statusCode).toBe(200)
    expect(result).toConformToSchema(schema)
    expect(result.data.length).toBeGreaterThan(0)
    expect(result.data.every((landUse) => landUse.sbi === '822222222')).toBe(
      true
    )
    expect(result.data[0].lu_code).toBe('FZGZK')
  })

  test('should GET same fake generated land use data with pointInTime filter', async () => {
    const { result, statusCode } = await server.inject({
      method: 'GET',
      url: '/SitiAgriApi/cv/landUseByBusinessParcel/sheet/SS7607/parcel/9466/sbi/822222222/list?pointInTime=2023-01-30+12:25:23'
    })

    expect(statusCode).toBe(200)
    expect(result).toConformToSchema(schema)
    expect(result.data.length).toBeGreaterThan(0)
    expect(result.data.every((landUse) => landUse.sbi === '822222222')).toBe(
      true
    )
    expect(result.data[0].lu_code).toBe('FZGZK')
  })

  test('should return 404 when pointInTime filter is not conform to the expected pattern', async () => {
    const { statusCode } = await server.inject({
      method: 'GET',
      url: '/SitiAgriApi/cv/landUseByBusinessParcel/sheet/SS7607/parcel/9466/sbi/822222222/list?pointInTime=2023-01-30'
    })
    expect(statusCode).toBe(404)
  })

  test('should return empty array when no parcel found', async () => {
    const { statusCode, result } = await server.inject({
      method: 'GET',
      url: '/SitiAgriApi/cv/landUseByBusinessParcel/sheet/SS7607/parcel/NOTFOUND/sbi/811111111/list'
    })
    expect(statusCode).toBe(200)
    expect(result.data.length).toBe(0)
  })

  test('should return empty array when no sheet found', async () => {
    const { statusCode, result } = await server.inject({
      method: 'GET',
      url: '/SitiAgriApi/cv/landUseByBusinessParcel/sheet/NOTFOUND/parcel/9466/sbi/811111111/list'
    })
    expect(statusCode).toBe(200)
    expect(result.data.length).toBe(0)
  })

  test('should return 403 when the SBI is not 9 digits', async () => {
    // arrange / act
    const { statusCode } = await server.inject({
      method: 'GET',
      url: '/SitiAgriApi/cv/landUseByBusinessParcel/sheet/SS7607/parcel/9466/sbi/NOTFOUND/list'
    })

    // assert
    expect(statusCode).toBe(403)
  })
})

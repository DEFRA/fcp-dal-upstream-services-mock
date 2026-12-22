import { beforeAll, describe, expect, test } from 'vitest'
import Hapi from '@hapi/hapi'
import { sitiagri } from '../../../../../src/routes/kits-v1/siti-agri.js'

const lists = {
  applications: (sbi) => `/SitiAgriApi/cv/appByBusiness/sbi/${sbi}/list`,
  agreements: (sbi) => `/SitiAgriApi/cv/agreementsByBusiness/sbi/${sbi}/list`,
  cphs: (sbi) => `/SitiAgriApi/cv/cphByBusiness/sbi/${sbi}/list`,
  'land use': (sbi) =>
    `/SitiAgriApi/cv/landUseByBusinessParcel/sheet/SS7607/parcel/9466/sbi/${sbi}/list`
}

describe('SitiAgri lists by SBI, as upstream checks the SBI', () => {
  let server
  beforeAll(async () => {
    server = Hapi.server()
    server.route(sitiagri)
    await server.initialize()
  })

  const get = (url) => server.inject({ method: 'GET', url })

  describe.each(Object.entries(lists))('%s', (_, url) => {
    test.each([
      '899999999',
      '012345678' // sfd-id-check: allow - a leading zero can't be in the synthetic range
    ])(
      'returns 200 with an empty list for %s, a 9-digit SBI no business has',
      async (sbi) => {
        // arrange / act
        const { statusCode, result } = await get(url(sbi))

        // assert
        expect(statusCode).toBe(200)
        expect(result).toEqual({ data: [], success: true, errorString: null })
      }
    )

    test.each([
      '12345678',
      '9000000000',
      '+812345678',
      '-12345678',
      '1',
      '0',
      'abc'
    ])('returns the waf 403 for %s, which is not 9 digits', async (sbi) => {
      // arrange / act
      const { statusCode } = await get(url(encodeURIComponent(sbi)))

      // assert
      expect(statusCode).toBe(403)
    })
  })

  test.each([
    ['cphs', lists.cphs],
    ['land use', lists['land use']]
  ])(
    'checks the SBI before pointInTime, then pointInTime before the lookup, for %s',
    async (_, url) => {
      // arrange / act
      const badSbi = await get(`${url('12345678')}?pointInTime=bad`)
      const unknownSbi = await get(`${url('899999999')}?pointInTime=bad`)

      // assert
      expect(badSbi.statusCode).toBe(403)
      expect(unknownSbi.statusCode).toBe(404)
    }
  )
})

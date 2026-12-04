import Boom from '@hapi/boom'
import { createLogger } from '../../common/helpers/logging/logger.js'
import { sbiToOrgId } from '../../factories/id-lookups.js'
import { retrieveOrganisationAgreements } from '../../factories/siti-agri/agreement.factory.js'
import { retrieveApplications } from '../../factories/siti-agri/application.factory.js'
import {
  retrieveCPHs,
  retrieveLandUseBySBIAndSheetAndParcel
} from '../../factories/siti-agri/cph.factory.js'

const logger = createLogger('siti-agri.route')
const responseWrapper = { errorString: null, success: true }

// upstream's waf forbids an sbi that isn't exactly 9 digits (a leading zero is allowed). any 9-digit
// sbi gets a 200, with an empty list when no business has it
const checkSbi = (request) => {
  const sbi = `${request?.params?.sbi}`
  if (!/^[0-9]{9}$/.test(sbi)) {
    throw Boom.forbidden(`bad sbi: ${sbi}, must be 9 digits`, request)
  }
  return sbi
}

const businessListResponse = (h, sbi, retrieve) => {
  const orgId = sbiToOrgId[sbi]
  return h.response({
    ...responseWrapper,
    data: orgId ? retrieve(sbi, orgId) : []
  })
}

export const sitiagri = [
  {
    method: 'GET',
    path: '/SitiAgriApi/cv/appByBusiness/sbi/{sbi}/list',
    handler: async (request, h) => {
      const sbi = checkSbi(request)

      return businessListResponse(h, sbi, retrieveApplications)
    }
  },
  {
    method: 'GET',
    path: '/SitiAgriApi/cv/agreementsByBusiness/sbi/{sbi}/list',
    handler: async (request, h) => {
      const sbi = checkSbi(request)

      return businessListResponse(h, sbi, retrieveOrganisationAgreements)
    }
  },
  {
    method: 'GET',
    path: '/SitiAgriApi/cv/cphByBusiness/sbi/{sbi}/list',
    handler: async (request, h) => {
      const sbi = checkSbi(request)

      // specifically handle uniquely odd `pointInTime` format requirements and error response
      if (
        !/^(\d{4}-\d{2}-\d{2}[ +]\d{2}:\d{2}:\d{2}|)$/.test(
          request.query.pointInTime ?? ''
        )
      ) {
        logger.warn(
          'pointInTime value must be empty, omitted, or match pattern: "YYYY-MM-DD hh:mm:ss"',
          request
        )
        return h
          .response(
            `<!doctype html><html lang="en"><head><title>HTTP Status 404 – Not Found</title></head>
            <body><h1>HTTP Status 404 – Not Found</h1></body></html>`
          )
          .code(404)
      }

      return businessListResponse(h, sbi, retrieveCPHs)
    }
  },
  {
    method: 'GET',
    path: '/SitiAgriApi/cv/landUseByBusinessParcel/sheet/{sheetId}/parcel/{parcelId}/sbi/{sbi}/list',
    handler: async (request, h) => {
      const sbi = checkSbi(request)
      const { sheetId, parcelId } = request?.params ?? {}
      const { pointInTime } = request?.query ?? {}

      // specifically handle uniquely odd `pointInTime` format requirements and error response
      if (
        !/^(\d{4}-\d{2}-\d{2}[ +]\d{2}:\d{2}:\d{2}|)$/.test(pointInTime ?? '')
      ) {
        logger.warn(
          'pointInTime value must be empty, omitted, or match pattern: "YYYY-MM-DD hh:mm:ss"',
          request
        )
        return h
          .response(
            `<!doctype html><html lang="en"><head><title>HTTP Status 404 – Not Found</title></head>
                  <body><h1>HTTP Status 404 – Not Found</h1></body></html>`
          )
          .code(404)
      }

      return businessListResponse(h, sbi, (_sbi, orgId) =>
        retrieveLandUseBySBIAndSheetAndParcel(sbi, sheetId, parcelId, orgId)
      )
    }
  }
]

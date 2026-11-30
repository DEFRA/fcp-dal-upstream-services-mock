import Boom from '@hapi/boom'
import { createLogger } from '../../common/helpers/logging/logger.js'
import {
  retrieveCovers,
  retrieveCoversSummary,
  retrieveGroupCentroids,
  retrieveParcelCentroids,
  retrieveParcelDetails,
  retrieveParcelGeometries,
  retrieveParcels
} from '../../factories/land/land.factory.js'

const logger = createLogger('land.route')

// Upstream's WAF only lets 1-19 digit organisationId path segments through.
const ORGANISATION_ID_PATTERN = /^\d{1,19}$/

// 19-digit values that overflow a Java Long fail upstream's path-param conversion with a plain 404
const JAVA_LONG_MAX = 9223372036854775807n

const extractOrganisationId = (request, { parseAsLong = true } = {}) => {
  const organisationId = request.params.organisationId
  if (!ORGANISATION_ID_PATTERN.test(organisationId)) {
    logger.warn(`Badly formed organisation ID (${organisationId})`)
    throw Boom.forbidden()
  }
  if (parseAsLong && BigInt(organisationId) > JAVA_LONG_MAX) {
    logger.warn(`Organisation ID overflows a Java Long (${organisationId})`)
    throw Boom.notFound()
  }
  return organisationId
}

const validateBbox = (request) => {
  // A repeated parameter uses the first value
  const bbox = [request.query.bbox].flat()[0]

  if (!bbox) {
    throw Boom.badRequest('bbox query parameter must be specified')
  }

  // Upstream returns 404 (not 400) if bbox isn't exactly 4 comma-separated numbers
  const coordinates = bbox.split(',')
  if (
    coordinates.length !== 4 ||
    coordinates.some((coordinate) =>
      Number.isNaN(Number.parseFloat(coordinate))
    )
  ) {
    logger.warn('bbox must contain 4 comma separated numbers')
    throw Boom.notFound()
  }

  return coordinates.map((coordinate) => Number.parseFloat(coordinate))
}

// group is a sheetId prefix (e.g. SS, SS76 or SS7607): only parcels whose sheetId starts with
// it are returned. A repeated parameter uses the first value.
const extractGroup = (request) => [request.query.group].flat()[0]

// groupSize is a Java int defaulting to 3. A blank value (e.g. groupSize=+, as + decodes to a
// space) also gives the default. Any other value that isn't a whole number fails upstream's
// query-param conversion with a plain 404, including groupSize=+1 (which decodes to " 1").
const DEFAULT_GROUP_SIZE = 3
const INTEGER_PATTERN = /^[+-]?\d+$/
const JAVA_INT_MAX = 2147483647 // sfd-id-check: allow - Java int limit, not a CRN
const JAVA_INT_MIN = -2147483648 // sfd-id-check: allow - Java int limit, not a CRN

const extractGroupSize = (request) => {
  const value = [request.query.groupSize].flat()[0]
  if (value === undefined || value.trim() === '') {
    return DEFAULT_GROUP_SIZE
  }
  const groupSize = Number(value)
  if (
    !INTEGER_PATTERN.test(value) ||
    groupSize > JAVA_INT_MAX ||
    groupSize < JAVA_INT_MIN
  ) {
    logger.warn(`groupSize is not an integer (${value})`)
    throw Boom.notFound()
  }
  return groupSize
}

// What upstream returns for a groupSize below 1, whatever the organisation
const NO_GROUPS_RESPONSE = { type: 'FeatureCollection', features: [null] }

const extractIncludeGeometries = (request) => {
  // A repeated parameter uses the first value
  const includeGeometries = [request.query.includeGeometries].flat()[0]
  return includeGeometries?.toLowerCase() === 'true'
}

// Dates must have format DD-MMM-YY (e.g. 10-Jul-24)
const HISTORIC_DATE_PATTERN = /^\d{2}-[A-Za-z]{3}-\d{2}$/

const PARSEABLE_DATE_PATTERN =
  /^(0[1-9]|[12]\d|3[01])-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2}$/

const validateHistoricDate = (request) => {
  const { historicDate } = request.params
  if (!HISTORIC_DATE_PATTERN.test(historicDate)) {
    logger.warn(`Badly formed historic date (${historicDate})`)
    throw Boom.forbidden()
  }
  if (!PARSEABLE_DATE_PATTERN.test(historicDate)) {
    logger.warn(`Unparseable historic date (${historicDate})`)
    throw Boom.internal()
  }
}

export const land = [
  {
    method: 'GET',
    path: '/lms/organisation/{organisationId}/parcels/historic/{historicDate}',
    handler: async (request, h) => {
      const organisationId = extractOrganisationId(request)
      validateHistoricDate(request)

      const parcels = retrieveParcels(organisationId)
      return h.response(parcels)
    }
  },
  {
    method: 'GET',
    path: '/lms/organisation/{organisationId}/parcel-details/historic/{historicDate}',
    handler: async (request, h) => {
      const organisationId = extractOrganisationId(request)
      validateHistoricDate(request)

      const parcelDetails = retrieveParcelDetails(organisationId)
      return h.response(parcelDetails)
    }
  },
  {
    method: 'GET',
    path: '/lms/organisation/{organisationId}/parcel/sheet-id/{sheetId}/parcel-id/{parcelId}/historic/{historicDate}/land-covers',
    handler: async (request, h) => {
      const { sheetId, parcelId } = request.params

      const organisationId = extractOrganisationId(request, {
        parseAsLong: false
      })
      validateHistoricDate(request)
      const includeGeometries = extractIncludeGeometries(request)

      const covers = retrieveCovers(
        organisationId,
        sheetId,
        parcelId,
        includeGeometries
      )
      return h.response(covers)
    }
  },
  {
    method: 'GET',
    path: '/lms/organisation/{organisationId}/covers-summary/historic/{historicDate}',
    handler: async (request, h) => {
      const organisationId = extractOrganisationId(request)
      validateHistoricDate(request)

      const coversSummary = retrieveCoversSummary(organisationId)
      return h.response(coversSummary)
    }
  },
  {
    method: 'GET',
    path: '/lms/organisation/{organisationId}/geometries',
    handler: async (request, h) => {
      const organisationId = extractOrganisationId(request)

      // bbox (left,bottom,right,top in EPSG:27700 metres) returns the parcels whose centroid
      // is in it, and 0,0,0,0 returns every parcel. historicDate is ignored.
      const bbox = validateBbox(request)

      const group = extractGroup(request)
      const geometries = retrieveParcelGeometries(organisationId, {
        group,
        bbox
      })
      return h.response(geometries)
    }
  },
  {
    method: 'GET',
    path: '/lms/organisation/{organisationId}/centroids',
    handler: async (request, h) => {
      const organisationId = extractOrganisationId(request)
      const group = extractGroup(request)
      const centroids = retrieveParcelCentroids(organisationId, { group })
      return h.response(centroids)
    }
  },
  {
    method: 'GET',
    path: '/lms/organisation/{organisationId}/centroids/groups',
    handler: async (request, h) => {
      const organisationId = extractOrganisationId(request)
      const groupSize = extractGroupSize(request)
      if (groupSize < 1) {
        return h.response(NO_GROUPS_RESPONSE)
      }
      const groupCentroids = retrieveGroupCentroids(organisationId, {
        groupSize
      })
      return h.response(groupCentroids)
    }
  }
]

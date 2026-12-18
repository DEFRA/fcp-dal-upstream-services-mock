import Boom from '@hapi/boom'
import {
  createAuthorisation,
  createOrganisation,
  deactivateOrganisation,
  deleteAuthorisation,
  lockOrganisation,
  reactivateOrganisation,
  retrieveOrganisation,
  retrieveOrganisationCustomers,
  searchOrganisations,
  unlockOrganisation,
  unrecognisedAuthorisationField,
  updateAdditionalOrganisationDetails,
  updateAuthorisation,
  updateOrganisation
} from '../../factories/organisation/organisation.factory.js'
import {
  checkId,
  checkOrgIdDigits,
  parsePersonId
} from '../../utils/shared-datatypes.js'
import {
  SEARCH_PHRASE_MAX_BYTES,
  internalServerError,
  isAnyJson,
  readSearchRequest,
  searchPage,
  unpagedSearchResult
} from '../../utils/search.js'
import { createPayloadValidator } from '../../utils/validatePayload.js'

// the longest phrases, in utf-8 bytes, an organisation search can take before upstream returns a
// 500. the other types have no limit (none up to 65535 bytes), though a long vendor number search
// is slow, and times out upstream after about 30 seconds (with ascii, between 18000 and 20000
// characters). the mock doesn't time out
const searchPhraseMaxBytes = {
  BUSINESS_NAME: SEARCH_PHRASE_MAX_BYTES - 1,
  BUSINESS_POSTCODE: SEARCH_PHRASE_MAX_BYTES,
  TRADER_NUMBER: SEARCH_PHRASE_MAX_BYTES - 1
}

// upstream pages these searches normally; it cuts the page from the matches of an sbi, vendor
// number or trader number search, and finds nothing by the person search's other types
const PAGED_SEARCH_FIELD_TYPES = new Set(['BUSINESS_NAME', 'BUSINESS_POSTCODE'])
const CUT_SEARCH_FIELD_TYPES = new Set([
  'SBI',
  'VENDOR_NUMBER',
  'TRADER_NUMBER'
])

// upstream sorts search results by name, comparing characters exactly (so capitals first). its
// order for the same name depends on the search (the same search gives the same order, but a
// different phrase can order them differently), so no key matches it; this uses id
const byName = (a, b) => {
  if (a.name === b.name) {
    return a.id - b.id
  }
  return a.name < b.name ? -1 : 1
}

const mapOrgToSearchResult = ({
  id,
  name,
  sbi,
  additionalSbiIds,
  confirmed,
  lastUpdatedOn,
  landConfirmed,
  deactivated,
  locked,
  address,
  correspondenceAddress,
  isFinancialToBusinessAddr,
  isCorrespondenceAsBusinessAddr
}) => ({
  id,
  name,
  sbi,
  additionalSbiIds,
  confirmed,
  lastUpdatedOn,
  landConfirmed,
  deactivated,
  locked,
  address,
  correspondenceAddress,
  isFinancialToBusinessAddr,
  isCorrespondenceAsBusinessAddr
})

const validateBusinessDetailsPayload = await createPayloadValidator(
  'routes/kits-v1/organisation-schema.oas.yml',
  (schema) =>
    schema.paths['/organisation/{organisationId}/business-details'].put
      .requestBody.content['application/json'].schema
)

const validateAdditionalBusinessDetailsPayload = await createPayloadValidator(
  'routes/kits-v1/organisation-schema.oas.yml',
  (schema) =>
    schema.paths['/organisation/{organisationId}/additional-business-details']
      .put.requestBody.content['application/json'].schema
)

const validateCreateOrganisationPayload = await createPayloadValidator(
  'routes/kits-v1/organisation-schema.oas.yml',
  (schema) =>
    schema.paths['/organisation/create/{personId}'].post.requestBody.content[
      'application/json'
    ].schema
)

const validateLockOrganisationPayload = await createPayloadValidator(
  'routes/kits-v1/organisation-schema.oas.yml',
  (schema) =>
    schema.paths['/organisation/{organisationId}/lock'].post.requestBody
      .content['application/json'].schema
)

const validateUnlockOrganisationPayload = await createPayloadValidator(
  'routes/kits-v1/organisation-schema.oas.yml',
  (schema) =>
    schema.paths['/organisation/{organisationId}/unlock'].post.requestBody
      .content['application/json'].schema
)

// upstream returns Tomcat's HTML 404 page when a path segment fails to route; only the status and
// content type matter to callers, so this is a minimal placeholder for the body
const notFoundPage =
  '<html><body><h1>HTTP Status 404 – Not Found</h1></body></html>'

// Upstream reports an unknown org or person (including, on PUT, a body personId that differs from
// the path personId) as a 404 naming which, a repeated role as a 409, and every other problem as
// "An error has occurred." with a 400 or, for any error the factory doesn't classify, a 500
const authorisationErrorResponse = (h, e) => {
  const code =
    e.isBoom && [400, 404, 409].includes(e.output.statusCode)
      ? e.output.statusCode
      : 500
  const errorStrings = {
    404: e.data?.errorString,
    409: 'Relation already exists'
  }
  const errorString = errorStrings[code] ?? 'An error has occurred.'
  return h.response({ data: null, success: false, errorString }).code(code)
}

const validateDeactivateOrganisationPayload = await createPayloadValidator(
  'routes/kits-v1/organisation-schema.oas.yml',
  (schema) =>
    schema.paths['/organisation/{organisationId}/deactivate'].post.requestBody
      .content['application/json'].schema
)

const validateReactivateOrganisationPayload = await createPayloadValidator(
  'routes/kits-v1/organisation-schema.oas.yml',
  (schema) =>
    schema.paths['/organisation/{organisationId}/reactivate'].post.requestBody
      .content['application/json'].schema
)

export const organisation = [
  {
    method: 'GET',
    path: '/organisation/{organisationId}',
    handler: async (request, h) => {
      const organisationId = checkId(request, 'organisationId')

      // Special cases to return specific status codes
      if (organisationId === '3000000500') {
        throw Boom.error('Server error from this API.')
      } else if (organisationId === '3000000401') {
        throw Boom.unauthorized('Unauthorized access to this API.')
      } else if (organisationId === '3000000403') {
        throw Boom.forbidden('Forbidden access to this API.')
      } else if (organisationId === '3000000206') {
        return h.response('{}').code(206)
      } else {
        return h.response({ _data: retrieveOrganisation(organisationId) })
      }
    }
  },
  {
    method: 'POST',
    path: '/organisation/search',
    options: { payload: { parse: false } },
    handler: async (request, h) => {
      const search = readSearchRequest(
        request,
        h,
        searchPhraseMaxBytes,
        isAnyJson
      )
      if (search.response) {
        return search.response
      }
      const { searchFieldType, phrase, page, size } = search
      const matches = () =>
        searchOrganisations(searchFieldType, phrase)
          .map(mapOrgToSearchResult)
          .sort(byName)

      if (PAGED_SEARCH_FIELD_TYPES.has(searchFieldType)) {
        return h.response(searchPage(matches(), page, size))
      }
      if (!CUT_SEARCH_FIELD_TYPES.has(searchFieldType)) {
        return h.response(unpagedSearchResult([]))
      }
      const found = matches()
      // upstream returns a 500 for a page that starts past the matches
      if (page * size > found.length) {
        return internalServerError(h)
      }
      return h.response(
        unpagedSearchResult(found.slice(page * size, (page + 1) * size))
      )
    }
  },
  {
    method: 'GET',
    path: '/authorisation/organisation/{organisationId}',
    handler: async (request, h) => {
      const organisationId = checkOrgIdDigits(request, 'organisationId')
      // throws a 404 for an unknown org, as upstream does, rather than listing no one
      retrieveOrganisation(organisationId)
      return h.response({
        _data: retrieveOrganisationCustomers(organisationId)
      })
    }
  },
  {
    method: 'PUT',
    path: '/organisation/{organisationId}/business-details',
    handler: async (request, h) => {
      const organisationId = checkOrgIdDigits(request, 'organisationId')
      const body = request.payload

      if (!body) {
        throw Boom.internal('empty request body')
      }

      if (typeof body !== 'object' || Array.isArray(body)) {
        throw Boom.badRequest('request body is not an object', request)
      }

      // upstream fails without a businessType, before it reports any other missing field
      if (!body.businessType) {
        throw Boom.internal('missing businessType')
      }

      if (!validateBusinessDetailsPayload(body)) {
        const [{ keyword, instancePath }] =
          validateBusinessDetailsPayload.errors
        const message = `invalid business details: ${keyword} ${instancePath}`
        // upstream only reports some invalid values as bad requests
        const isServerError =
          keyword === 'maxLength' ||
          (keyword === 'pattern' && instancePath === '/email')
        throw isServerError
          ? Boom.internal(message)
          : Boom.badRequest(message, request)
      }

      try {
        updateOrganisation(organisationId, body)
      } catch (e) {
        // upstream returns a 500, not a 404, for an unknown org
        throw Boom.internal(e.message)
      }
      return h.response().code(204)
    }
  },
  {
    method: 'PUT',
    path: '/organisation/{organisationId}/additional-business-details',
    handler: async (request, h) => {
      const organisationId = checkOrgIdDigits(request, 'organisationId')
      const body = request.payload

      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw Boom.badRequest('request body is not an object', request)
      }

      if (!validateAdditionalBusinessDetailsPayload(body)) {
        const { errors } = validateAdditionalBusinessDetailsPayload
        const message = `invalid additional business details: ${JSON.stringify(errors)}`
        // upstream reports a too long registration number as a server error
        throw errors.some(({ keyword }) =>
          ['maxLength', 'maximum'].includes(keyword)
        )
          ? Boom.internal(message)
          : Boom.badRequest(message, request)
      }

      try {
        updateAdditionalOrganisationDetails(organisationId, body)
      } catch (e) {
        // upstream returns a 500, not a 404, for an unknown org or reference data id
        throw Boom.internal(e.message)
      }

      return h.response().code(204)
    }
  },
  {
    method: 'POST',
    path: '/organisation/create/{personId}',
    handler: async (request, h) => {
      const personId = checkOrgIdDigits(request, 'personId')
      const body = request.payload

      if (!body) {
        throw Boom.internal('empty request body')
      }
      if (typeof body !== 'object' || Array.isArray(body)) {
        throw Boom.badRequest('request body is not an object', request)
      }
      if (body.id != null) {
        throw Boom.badRequest('Malformed data - id should be null', request)
      }
      // upstream fails without these, before it reports any other invalid field
      if (!body.businessType || !body.address) {
        throw Boom.internal('missing businessType or address')
      }

      if (!validateCreateOrganisationPayload(body)) {
        const { errors } = validateCreateOrganisationPayload
        const message = `invalid organisation: ${JSON.stringify(errors)}`
        // upstream rejects a long name as a bad request, but fails on other long values and a bad email
        const isServerError = errors.some(
          ({ keyword, instancePath }) =>
            (keyword === 'maxLength' && instancePath !== '/name') ||
            (keyword === 'pattern' && instancePath === '/email')
        )
        throw isServerError
          ? Boom.internal(message)
          : Boom.badRequest(message, request)
      }

      try {
        return h.response({ _data: createOrganisation(personId, body) })
      } catch (e) {
        // upstream returns a 500, not a 404, for an unknown person
        throw Boom.internal(e.message)
      }
    }
  },
  {
    method: 'POST',
    path: '/organisation/{organisationId}/lock',
    handler: async (request, h) => {
      const organisationId = checkId(request, 'organisationId')

      if (!validateLockOrganisationPayload(request.payload)) {
        throw Boom.badRequest(
          'validation error while processing input',
          request
        )
      }

      lockOrganisation(organisationId)

      return h.response().code(204)
    }
  },
  {
    method: 'POST',
    path: '/organisation/{organisationId}/unlock',
    handler: async (request, h) => {
      const organisationId = checkId(request, 'organisationId')

      if (!validateUnlockOrganisationPayload(request.payload)) {
        throw Boom.badRequest(
          'validation error while processing input',
          request
        )
      }

      unlockOrganisation(organisationId)

      return h.response().code(204)
    }
  },
  {
    method: 'POST',
    path: '/organisation/{organisationId}/deactivate',
    handler: async (request, h) => {
      const organisationId = checkId(request, 'organisationId')

      if (!validateDeactivateOrganisationPayload(request.payload)) {
        throw Boom.badRequest(
          'validation error while processing input',
          request
        )
      }

      deactivateOrganisation(organisationId)

      return h.response().code(204)
    }
  },
  {
    method: 'POST',
    path: '/organisation/{organisationId}/reactivate',
    handler: async (request, h) => {
      const organisationId = checkId(request, 'organisationId')

      if (!validateReactivateOrganisationPayload(request.payload)) {
        throw Boom.badRequest(
          'validation error while processing input',
          request
        )
      }

      reactivateOrganisation(organisationId)

      return h.response().code(204)
    }
  },
  {
    method: 'POST',
    path: '/SitiAgriApi/authorisation/organisation/{orgId}/authorisation',
    handler: async (request, h) => {
      const orgId = checkOrgIdDigits(request)
      const unrecognised = unrecognisedAuthorisationField(request.payload)
      if (unrecognised) {
        return h.response(unrecognised).type('text/plain').code(400)
      }
      try {
        createAuthorisation(orgId, request.payload)
        return h
          .response({ data: null, success: true, errorString: null })
          .code(200)
      } catch (e) {
        return authorisationErrorResponse(h, e)
      }
    }
  },
  {
    method: 'PUT',
    path: '/SitiAgriApi/authorisation/organisation/{orgId}/authorisation/person/{personId}',
    handler: async (request, h) => {
      const orgId = checkOrgIdDigits(request)
      const personId = parsePersonId(request)
      if (personId === null) {
        return h.response(notFoundPage).type('text/html').code(404)
      }
      const unrecognised = unrecognisedAuthorisationField(request.payload)
      if (unrecognised) {
        return h.response(unrecognised).type('text/plain').code(400)
      }

      try {
        updateAuthorisation(orgId, personId, request.payload)
        return h
          .response({ data: null, success: true, errorString: null })
          .code(200)
      } catch (e) {
        return authorisationErrorResponse(h, e)
      }
    }
  },
  {
    method: 'DELETE',
    path: '/SitiAgriApi/authorisation/organisation/{orgId}/authorisation',
    handler: async (request, h) => {
      const orgId = checkOrgIdDigits(request)
      const unrecognised = unrecognisedAuthorisationField(request.payload)
      if (unrecognised) {
        return h.response(unrecognised).type('text/plain').code(400)
      }

      try {
        deleteAuthorisation(orgId, request.payload)
        return h
          .response({ data: null, success: true, errorString: null })
          .code(200)
      } catch (e) {
        return authorisationErrorResponse(h, e)
      }
    }
  }
]

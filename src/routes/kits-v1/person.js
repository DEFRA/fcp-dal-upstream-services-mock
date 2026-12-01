import Boom from '@hapi/boom'
import { createLogger } from '../../common/helpers/logging/logger.js'
import { config } from '../../config.js'
import {
  crnToPersonId,
  personIdToDigitalContactPartyId
} from '../../factories/id-lookups.js'
import {
  allPeople,
  createPerson,
  deactivatePerson,
  findDuplicatePerson,
  lockPerson,
  retrievePerson,
  retrievePersonOrgs,
  searchPeople,
  unlockPerson,
  updatePerson
} from '../../factories/person/person.factory.js'
import { createPayloadValidator } from '../../utils/validatePayload.js'

const logger = createLogger('person.route')

// the shortest `primarySearchPhrase` upstream accepts for each searchFieldType, compared as
// text, as upstream reads a number or boolean phrase as text
const searchPhraseMinLengths = {
  CUSTOMER_REFERENCE: 10,
  PERSONAL_IDENTIFIER: 9,
  CUSTOMER_NAME: 1,
  CUSTOMER_POSTCODE: 5,
  VENDOR_NUMBER: 6,
  TRADER_NUMBER: 6,
  // upstream also takes the organisation search's types, with that search's lengths, but finds
  // nobody by them
  SBI: 9,
  BUSINESS_NAME: 2,
  BUSINESS_POSTCODE: 5
}

const mapPersonToSearchResult = ({
  id,
  firstName,
  lastName,
  address,
  personalIdentifiers,
  nationalInsuranceNumber,
  customerReferenceNumber,
  email,
  locked,
  deactivated
}) => ({
  id,
  fullName: [firstName, lastName].filter(Boolean).join(' '),
  primaryAddress: address,
  personalIdentifiers,
  nationalInsuranceNumber: nationalInsuranceNumber || null,
  customerReference: customerReferenceNumber,
  // upstream returns an empty string for a person without an email address
  email: email ?? '',
  locked,
  deactivated
})

const mapPersonToPartyDigitalContact = (
  { id, emailValidated },
  requestEmail
) => ({
  id: personIdToDigitalContactPartyId[id],
  partyId: id, // partyId is the personId here (a party can also be an organisation elsewhere)
  mdmPartyContactId: null,
  digitalContactType: { id: 100301, type: 'Email Address' }, // 100301 = EMAIL_ADDRESS (not 100306 CORRESPONDENCE_EMAIL)
  digitalAddress: requestEmail, // Bit unusual, but the API echos back the same email address passed in the url params
  validated: emailValidated // Returns whether the persons existing email is validated, not the one in the request!
})

const mapPersonToDuplicate = ({
  customerReferenceNumber,
  firstName,
  lastName,
  landline,
  mobile,
  dateOfBirth,
  id
}) => ({
  customerReferenceNumber,
  firstName,
  lastName,
  landline,
  mobile,
  dateOfBirth,
  id
})

const validateUpdatePersonPayload = await createPayloadValidator(
  'routes/kits-v1/person-schema.oas.yml',
  (schema) =>
    schema.paths['/person/{personId}'].put.requestBody.content[
      'application/json'
    ].schema,
  { allErrors: true }
)

const validateLockPersonPayload = await createPayloadValidator(
  'routes/kits-v1/person-schema.oas.yml',
  (schema) =>
    schema.paths['/person/{personId}/lock'].post.requestBody.content[
      'application/json'
    ].schema
)

const validateUnlockPersonPayload = await createPayloadValidator(
  'routes/kits-v1/person-schema.oas.yml',
  (schema) =>
    schema.paths['/person/{personId}/unlock'].post.requestBody.content[
      'application/json'
    ].schema
)

const validateDeactivatePersonPayload = await createPayloadValidator(
  'routes/kits-v1/person-schema.oas.yml',
  (schema) =>
    schema.paths['/person/{personId}/deactivate'].post.requestBody.content[
      'application/json'
    ].schema
)

const validateCreatePersonPayload = await createPayloadValidator(
  'routes/kits-v1/person-schema.oas.yml',
  (schema) =>
    schema.paths['/person/create'].post.requestBody.content['application/json']
      .schema
)

/**
 * Get an integer path param from the request, in the range accepted by upstream
 * @param {*} request
 * @param {string} paramName
 * @returns the parsed id
 * @throws {Boom.Boom} 403 if the param is not an integer in the acceptable range
 */
const checkPathId = (request, paramName) => {
  const id = Number.parseInt(request.params[paramName], 10)

  if (Number.isNaN(id) || id < 0 || `${id}`.length > 20) {
    throw Boom.forbidden(
      `bad ${paramName}: ${id}, is not an integer in the acceptable range`,
      request
    )
  }

  return id
}

// Not thrown as a Boom error, as emulateUpstreamErrors would replace this body
const unableToProcessJson = (h) =>
  h.response({ code: 400, message: 'Unable to process JSON' }).code(400)

const checkPersonId = (request) => checkPathId(request, 'personId')

const isJsonContentType = (request) =>
  /^application\/json\b/i.test(request.headers['content-type'] ?? '')

const updatePersonStringFields = [
  'title',
  'otherTitle',
  'firstName',
  'middleName',
  'lastName',
  'landline',
  'mobile',
  'email'
]

// upstream ignores unknown address fields, whatever their type
const updatePersonAddressFields = Object.keys(
  validateUpdatePersonPayload.schema.properties.address.oneOf[0].properties
)

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

// upstream can only map a string field from a scalar, and dateOfBirth from a whole number
const isMappableScalar = (value) =>
  value === null || !(typeof value === 'object')
const isMappableDate = (value) =>
  value == null ||
  Number.isInteger(value) ||
  (typeof value === 'string' && /^-?\d*$/.test(value))

// returns the body, null for an empty or null body, or undefined when upstream can't map it
const parseUpdatePersonBody = (payload) => {
  const text = payload?.toString() ?? ''
  if (!text.trim()) {
    return null
  }
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return undefined
  }
  if (body === null) {
    return null
  }
  const mappable =
    isPlainObject(body) &&
    updatePersonStringFields.every((field) => isMappableScalar(body[field])) &&
    isMappableDate(body.dateOfBirth) &&
    (body.address == null ||
      (isPlainObject(body.address) &&
        updatePersonAddressFields.every((field) =>
          isMappableScalar(body.address[field])
        )))
  return mappable ? body : undefined
}

// upstream rejects these fields with an empty 400 when they are too long, after the 422 rules
const lengthLimitedPath = /^\/(address\/[^/]+|landline|mobile)$/
const postalCodePath = '/address/postalCode'
const POSTCODE_MAX_LENGTH = 8

// the status upstream gives a body that maps, or 204 when it is valid
const updatePersonPayloadStatus = (body) => {
  const errors = validateUpdatePersonPayload(body)
    ? []
    : validateUpdatePersonPayload.errors
  const isTooLong = ({ instancePath, keyword }) =>
    keyword === 'maxLength' && lengthLimitedPath.test(instancePath)
  const tooLongPaths = new Set(
    errors.filter(isTooLong).map(({ instancePath }) => instancePath)
  )
  // the oneOf and null type errors that only come from a field being too long, on that field
  // and on the address object around it. other errors on the field, like a pattern, still fail
  const isFromTooLong = ({ instancePath, keyword }) =>
    instancePath !== '' &&
    (keyword === 'oneOf' || keyword === 'type') &&
    [...tooLongPaths].some(
      (path) => path === instancePath || path.startsWith(`${instancePath}/`)
    )
  const failedPaths = new Set(
    errors
      .filter((error) => !isTooLong(error) && !isFromTooLong(error))
      .map(({ instancePath }) => instancePath)
  )
  const futureDateOfBirth =
    body.dateOfBirth != null && Number(body.dateOfBirth) > Date.now()
  if (failedPaths.size > 0 || futureDateOfBirth) {
    logger.info(
      `validateUpdatePersonPayload failed: ${JSON.stringify(validateUpdatePersonPayload.errors)}`
    )
    return 422
  }
  if (tooLongPaths.size === 0) {
    return 204
  }
  // a postcode that only fits without its spaces gets past the length check, and fails later
  const compactPostcode = `${body.address?.postalCode ?? ''}`.replaceAll(
    ' ',
    ''
  )
  const onlyPostcodeTooLong =
    tooLongPaths.size === 1 &&
    tooLongPaths.has(postalCodePath) &&
    compactPostcode.length <= POSTCODE_MAX_LENGTH
  return onlyPostcodeTooLong ? 500 : 400
}

// a repeated query parameter takes its first value, as upstream does
const firstQueryValue = (request, name) => [request.query[name]].flat()[0]

const INT32_MAX = 2 ** 31 - 1
const INT32_MIN = -(2 ** 31)

// upstream defaults
const DEFAULT_PAGE = 1
const DEFAULT_PAGE_SIZE = 20

// upstream 404s a page parameter that isn't an int32, and uses the default when it's empty
const parsePageParam = (request, name, defaultValue) => {
  const value = firstQueryValue(request, name)
  if (value === undefined || value === '') {
    return defaultValue
  }
  const number = Number(value)
  if (!/^-?\d+$/.test(value) || number > INT32_MAX || number < INT32_MIN) {
    throw Boom.notFound(`bad ${name}: ${value}`, request)
  }
  return number
}

// upstream sorts names ignoring case, and null sbis first
const organisationSortKeys = {
  name: (a, b) =>
    `${a.name}`.toLowerCase().localeCompare(`${b.name}`.toLowerCase()),
  sbi: (a, b) => (a.sbi ?? -Infinity) - (b.sbi ?? -Infinity)
}

// not thrown as a Boom error, as emulateUpstreamErrors would replace this body
const internalServerError = (h) =>
  h.response({ code: 500, message: 'HTTP 500 Internal Server Error' }).code(500)
const checkDigitalContactPartyId = (request) =>
  checkPathId(request, 'digitalContactPartyId')

// the longest phrases, in utf-8 bytes, upstream can search with before it returns a 500. a name
// search's surname and first name phrases have one byte less; vendor and trader number searches
// have no limit (none up to 65535 bytes), nor do the organisation search's types (none up to
// 40000 bytes)
const SEARCH_PHRASE_MAX_BYTES = 32767
const searchPhraseMaxBytes = {
  CUSTOMER_REFERENCE: SEARCH_PHRASE_MAX_BYTES,
  PERSONAL_IDENTIFIER: SEARCH_PHRASE_MAX_BYTES,
  CUSTOMER_NAME: SEARCH_PHRASE_MAX_BYTES - 1,
  CUSTOMER_POSTCODE: SEARCH_PHRASE_MAX_BYTES
}

const SEARCH_DEFAULT_PAGE_SIZE = 20
const SEARCH_MAX_PAGE_SIZE = 100

// upstream sorts search results by full name, comparing characters exactly (so capitals first),
// then by id (or crn, which gave the same order for every tie seen)
const byFullName = (a, b) => {
  if (a.fullName === b.fullName) {
    return a.id - b.id
  }
  return a.fullName < b.fullName ? -1 : 1
}

const isSearchInt = (value) =>
  Number.isFinite(value) &&
  Math.trunc(value) >= INT32_MIN &&
  Math.trunc(value) <= INT32_MAX

// upstream reads offset and limit as int32s: a number is truncated, a string must be a whole
// number (padding and a sign allowed), and an empty string or null is missing
const parseSearchInt = (value) => {
  if (value == null || value === '') {
    return { value: null }
  }
  if (typeof value === 'number') {
    return isSearchInt(value) ? { value: Math.trunc(value) } : undefined
  }
  if (typeof value === 'string' && /^\s*[+-]?\d+\s*$/.test(value)) {
    const number = Number(value)
    return isSearchInt(number) ? { value: number } : undefined
  }
  return undefined
}

const isTextValue = (value) =>
  value == null || ['string', 'number', 'boolean'].includes(typeof value)

// returns the body with a known searchFieldType and int offset and limit, null for an empty or
// null body, or undefined when upstream can't map it
const parseSearchBody = (payload) => {
  const text = payload?.toString() ?? ''
  if (!text.trim()) {
    return null
  }
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return undefined
  }
  if (body === null) {
    return null
  }
  if (!isPlainObject(body)) {
    return undefined
  }
  const { searchFieldType, primarySearchPhrase, secondarySearchPhrase } = body
  // upstream ignores the case of the searchFieldType, and the space around it
  const fieldType =
    typeof searchFieldType === 'string'
      ? searchFieldType.trim().toUpperCase()
      : searchFieldType
  const offset = parseSearchInt(body.offset)
  const limit = parseSearchInt(body.limit)
  const mappable =
    (fieldType == null || Object.hasOwn(searchPhraseMinLengths, fieldType)) &&
    isTextValue(primarySearchPhrase) &&
    isTextValue(secondarySearchPhrase) &&
    offset &&
    limit
  return mappable
    ? {
        ...body,
        searchFieldType: fieldType,
        offset: offset.value,
        limit: limit.value
      }
    : undefined
}

export const person = [
  {
    method: 'GET',
    path: '/person/{email}/validateEmail',
    handler: async (request, h) => {
      const email = request.params.email.toLowerCase()
      const emailDuplicated = allPeople().some(
        (person) =>
          person.email?.toLowerCase() === email && person.emailValidated
      )
      return h.response({ _data: { emailDuplicated } })
    }
  },
  {
    method: 'GET',
    path: '/person/{personId}/{email}/confirm',
    handler: async (request, h) => {
      const personId = checkPersonId(request)
      const person = retrievePerson(personId)

      if (!person.email) {
        logger.info(
          `confirm email: person with personId ${personId} has no email address`
        )
        throw Boom.notFound()
      }

      if (
        person.email.toLowerCase() === request.params.email.toLowerCase() &&
        person.emailValidated
      ) {
        logger.info(
          `Email for person with personId ${personId} is already validated`
        )
        throw Boom.conflict('HTTP 409 Conflict', request)
      }

      const email = request.params.email.toLowerCase()
      if (
        allPeople().some(
          (other) =>
            other.id !== personId &&
            other.email?.toLowerCase() === email &&
            other.emailValidated
        )
      ) {
        logger.info(
          `confirm email: email is already verified by another person`
        )
        throw Boom.conflict('HTTP 409 Conflict', request)
      }

      return h.response({
        _data: mapPersonToPartyDigitalContact(person, request.params.email)
      })
    }
  },
  {
    method: 'POST',
    path: '/verify-email/{digitalContactPartyId}',
    handler: async (request, h) => {
      const digitalContactPartyId = checkDigitalContactPartyId(request)

      // The body is the email address as plain text. Not thrown as a Boom error, as
      // emulateUpstreamErrors would replace this body
      const email = request.payload
      if (typeof email !== 'string' || email.trim() === '') {
        logger.info(
          `No email provided for digitalContactPartyId ${digitalContactPartyId}`
        )
        return h
          .response({ code: 500, message: 'HTTP 500 Internal Server Error' })
          .code(500)
      }

      // Upstream does not check the digital contact exists - an unknown id still succeeds
      return h.response({ _data: 'Success' })
    }
  },
  {
    method: 'POST',
    path: '/person/check/duplicates',
    options: {
      payload: {
        failAction: (_request, h) => unableToProcessJson(h).takeover()
      }
    },
    handler: async (request, h) => {
      const { payload } = request
      if (
        payload == null ||
        payload === '' ||
        (Buffer.isBuffer(payload) && !payload.length)
      ) {
        throw Boom.internal('missing request body', request)
      }

      // Upstream returns this for any body it can't read as an object, including `[]`
      if (
        typeof payload !== 'object' ||
        Array.isArray(payload) ||
        Buffer.isBuffer(payload)
      ) {
        logger.info('check duplicates: payload is not a JSON object')
        return unableToProcessJson(h)
      }

      const duplicate = findDuplicatePerson(payload)
      return h.response({
        _data: duplicate ? mapPersonToDuplicate(duplicate) : null
      })
    }
  },
  {
    method: 'GET',
    path: '/person/{personId}/summary',
    handler: async (request, h) => {
      let personId = checkPersonId(request)

      if (personId === config.get('personIdOverride')) {
        const crn = request?.headers?.crn
        personId = crnToPersonId[crn]
      }

      const { role, privileges, lastUpdatedOn, ...personData } =
        retrievePerson(personId)

      return h.response({ _data: personData })
    }
  },
  {
    method: 'POST',
    path: '/person/search',
    options: { payload: { parse: false } },
    handler: async (request, h) => {
      if (!isJsonContentType(request)) {
        return h
          .response({ code: 415, message: 'HTTP 415 Unsupported Media Type' })
          .code(415)
      }
      const body = parseSearchBody(request.payload)
      if (body === undefined) {
        return unableToProcessJson(h)
      }
      if (body?.searchFieldType == null || body.primarySearchPhrase == null) {
        throw Boom.internal(
          'missing searchFieldType or primarySearchPhrase',
          request
        )
      }
      const { searchFieldType, offset, limit } = body
      const phrase = `${body.primarySearchPhrase}`
      if (phrase.length < searchPhraseMinLengths[searchFieldType]) {
        throw Boom.badRequest(
          `bad primarySearchPhrase: ${phrase}, it must comprise ` +
            `${searchPhraseMinLengths[searchFieldType]} or more characters`,
          request
        )
      }
      const secondaryPhrase =
        body.secondarySearchPhrase == null
          ? ''
          : `${body.secondarySearchPhrase}`
      const maxBytes = searchPhraseMaxBytes[searchFieldType] ?? Infinity
      const tooLong = (text) => Buffer.byteLength(text) > maxBytes
      if (
        limit < 0 ||
        tooLong(phrase) ||
        (searchFieldType === 'CUSTOMER_NAME' && tooLong(secondaryPhrase))
      ) {
        return internalServerError(h)
      }
      const size =
        limit >= 1 && limit <= SEARCH_MAX_PAGE_SIZE
          ? limit
          : SEARCH_DEFAULT_PAGE_SIZE
      // || 0 turns the -0 of a small negative offset into 0
      const page = Math.trunc((offset ?? 0) / size) || 0
      if (page < 0) {
        return internalServerError(h)
      }

      const matches = searchPeople(searchFieldType, phrase, secondaryPhrase)
        .map(mapPersonToSearchResult)
        .sort(byFullName)
      const data = matches.slice(page * size, (page + 1) * size)

      return h.response({
        _data: data,
        _page: {
          number: page,
          size,
          totalPages: Math.ceil(matches.length / size),
          numberOfElements: data.length,
          totalElements: matches.length
        }
      })
    }
  },
  {
    method: 'GET',
    path: '/organisation/person/{personId}/summary',
    handler: async (request, h) => {
      const personId = checkPersonId(request)
      // upstream checks these in this order
      const page = parsePageParam(request, 'page', DEFAULT_PAGE)
      const size = parsePageParam(request, 'page-size', DEFAULT_PAGE_SIZE)
      const sortBy = firstQueryValue(request, 'sort-by') || 'name'
      if (!organisationSortKeys[sortBy]) {
        throw Boom.badRequest(`unknown sort-by: ${sortBy}`, request)
      }

      const search = firstQueryValue(request, 'search')
      if (search === undefined) {
        logger.info('search is missing')
        return internalServerError(h)
      }

      try {
        retrievePerson(personId)
      } catch (error) {
        if (error.output?.statusCode === 404) {
          return internalServerError(h)
        }
        throw error
      }

      if (size < 1) {
        // not thrown as a Boom error, as emulateUpstreamErrors would replace this body
        return h
          .response('Size must be greater than 0')
          .type('text/plain')
          .code(400)
      }

      const term = search.toLowerCase()
      const order = firstQueryValue(request, 'order') || 'asc'
      const descending = order !== 'asc'
      const orgs = retrievePersonOrgs(personId)
        .filter(
          ({ name, sbi }) =>
            `${name}`.toLowerCase().includes(term) ||
            (sbi != null && `${sbi}`.includes(term))
        )
        .sort(organisationSortKeys[sortBy])
      if (descending) {
        orgs.reverse()
      }

      const totalPages = Math.ceil(orgs.length / size)
      if (page < 1 || (orgs.length > 0 && page > totalPages)) {
        throw Boom.internal(`page ${page} is out of range`, request)
      }

      const data = orgs.slice((page - 1) * size, page * size)
      return h.response({
        _data: data,
        _page: {
          number: page,
          size,
          totalPages,
          numberOfElements: data.length,
          totalElements: orgs.length
        }
      })
    }
  },
  {
    method: 'PUT',
    path: '/person/{personId}',
    options: { payload: { parse: false } },
    handler: async (request, h) => {
      const personId = checkPersonId(request)
      // upstream checks these in this order
      if (!isJsonContentType(request)) {
        return h
          .response({ code: 415, message: 'HTTP 415 Unsupported Media Type' })
          .code(415)
      }

      const body = parseUpdatePersonBody(request.payload)
      if (body === undefined) {
        return unableToProcessJson(h)
      }

      retrievePerson(personId)

      if (body === null) {
        return h.response('source cannot be null').type('text/plain').code(400)
      }

      const status = updatePersonPayloadStatus(body)
      if (status === 422) {
        throw Boom.badData('validation error while processing input', request)
      }
      if (status === 400) {
        // upstream sends an empty body
        return h.response().type('application/octet-stream').code(400)
      }
      if (status === 500) {
        throw Boom.internal('postcode is too long', request)
      }

      updatePerson(personId, body)
      return h.response().code(204)
    }
  },
  {
    method: 'POST',
    path: '/person/{personId}/lock',
    handler: async (request, h) => {
      const personId = checkPersonId(request)

      if (!validateLockPersonPayload(request.payload)) {
        throw Boom.badRequest(
          'validation error while processing input',
          request
        )
      }

      lockPerson(personId)
      return h.response().code(204)
    }
  },
  {
    method: 'POST',
    path: '/person/{personId}/unlock',
    handler: async (request, h) => {
      const personId = checkPersonId(request)

      if (!validateUnlockPersonPayload(request.payload)) {
        throw Boom.badRequest(
          'validation error while processing input',
          request
        )
      }

      unlockPerson(personId)
      return h.response().code(204)
    }
  },
  {
    method: 'POST',
    path: '/person/{personId}/deactivate',
    handler: async (request, h) => {
      const personId = checkPersonId(request)

      if (!validateDeactivatePersonPayload(request.payload)) {
        throw Boom.badRequest(
          'validation error while processing input',
          request
        )
      }

      // kits upgrade fails with a 500 (not a 400) above these lengths
      const { reason, note } = request.payload
      if (`${reason ?? ''}`.length > 100 || `${note ?? ''}`.length > 4000) {
        throw Boom.internal(
          'reason or note exceeds the maximum length',
          request
        )
      }

      deactivatePerson(personId)
      return h.response().code(204)
    }
  },
  {
    method: 'POST',
    path: '/person/create',
    handler: async (request, h) => {
      if (request.payload === '' || request.payload === null) {
        throw Boom.badRequest('source cannot be null', request)
      }
      if (
        typeof request.payload !== 'object' ||
        Array.isArray(request.payload)
      ) {
        throw Boom.badRequest('missing or invalid request body', request)
      }
      if (!validateCreatePersonPayload(request.payload)) {
        throw Boom.badData('validation error while processing input', request)
      }
      return h.response({
        _data: createPerson(request.payload)
      })
    }
  }
]

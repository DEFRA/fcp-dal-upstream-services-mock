import Boom from '@hapi/boom'

// the person and organisation searches read a request the same way, and accept every
// searchFieldType of both, each with its own shortest `primarySearchPhrase`. a phrase is measured
// as text, as written in the request, so a number counts the characters of its json
export const SEARCH_PHRASE_MIN_LENGTHS = {
  CUSTOMER_REFERENCE: 10,
  PERSONAL_IDENTIFIER: 9,
  CUSTOMER_NAME: 1,
  CUSTOMER_POSTCODE: 5,
  VENDOR_NUMBER: 6,
  TRADER_NUMBER: 6,
  SBI: 9,
  BUSINESS_NAME: 2,
  BUSINESS_POSTCODE: 5
}

// the longest phrases, in utf-8 bytes, some searches can take before upstream returns a 500
export const SEARCH_PHRASE_MAX_BYTES = 32767

const SEARCH_DEFAULT_PAGE_SIZE = 20
const SEARCH_MAX_PAGE_SIZE = 100

const INT32_MAX = 2 ** 31 - 1
const INT32_MIN = -(2 ** 31)

// not thrown as boom errors, as emulateUpstreamErrors would replace these bodies
export const unableToProcessJson = (h) =>
  h.response({ code: 400, message: 'Unable to process JSON' }).code(400)
export const internalServerError = (h) =>
  h.response({ code: 500, message: 'HTTP 500 Internal Server Error' }).code(500)
const unsupportedMediaType = (h) =>
  h
    .response({ code: 415, message: 'HTTP 415 Unsupported Media Type' })
    .code(415)

export const isJsonContentType = (request) =>
  /^application\/json\b/i.test(request.headers['content-type'] ?? '')

// the content-type's type and subtype. hapi has already rejected one it can't parse (no single
// slash, or a multipart type without a boundary) with a 400, as upstream does
const parseMediaType = (contentType) => {
  const [type, subtype] = contentType.split(';')[0].trim().split('/')
  return { type, subtype }
}

// the person search only reads application/json, in any case
export const isApplicationJson = ({ type, subtype }) =>
  type.toLowerCase() === 'application' && subtype.toLowerCase() === 'json'

// the organisation search reads any type whose subtype is json, in any case, or ends with +json,
// or is javascript, x-javascript or x-json, in lowercase only (so `text/json`, `application/geo+json`
// and `text/javascript`, but not `application/geo+JSON`)
const LOWERCASE_JSON_SUBTYPES = new Set([
  'javascript',
  'x-javascript',
  'x-json'
])
export const isAnyJson = ({ subtype }) =>
  subtype.toLowerCase() === 'json' ||
  subtype.endsWith('+json') ||
  LOWERCASE_JSON_SUBTYPES.has(subtype)

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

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

const PHRASE_FIELDS = new Set(['primarySearchPhrase', 'secondarySearchPhrase'])

// upstream reads a number phrase as it is written, so `1e8` is 3 characters, not 9
const keepPhraseNumberText = (key, value, context) =>
  PHRASE_FIELDS.has(key) && typeof value === 'number' ? context.source : value

// returns the body with a known searchFieldType and int offset and limit, null for an empty or
// null body, or undefined when upstream can't map it
const parseSearchBody = (payload) => {
  const text = payload?.toString() ?? ''
  if (!text.trim()) {
    return null
  }
  let body
  try {
    body = JSON.parse(text, keepPhraseNumberText)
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
    (fieldType == null ||
      Object.hasOwn(SEARCH_PHRASE_MIN_LENGTHS, fieldType)) &&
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

/**
 * Reads a search request in the order upstream checks it. Returns either `{ response }`, the
 * response to send instead, or the search: `{ searchFieldType, phrase, secondaryPhrase, page,
 * size }`. Throws the errors that emulateUpstreamErrors turns into upstream's responses.
 * @param {object} request the hapi request, with an unparsed payload
 * @param {object} h the hapi response toolkit
 * @param {object} maxBytes the longest phrase, in utf-8 bytes, by searchFieldType; a type left out
 * has no limit. a CUSTOMER_NAME limit also applies to the secondary phrase
 * @param {Function} readsMediaType whether the search reads a body of a media type, given its
 * `{ type, subtype }`
 */
export const readSearchRequest = (request, h, maxBytes, readsMediaType) => {
  const contentType = request.headers['content-type']
  if (!contentType || !readsMediaType(parseMediaType(contentType))) {
    return { response: unsupportedMediaType(h) }
  }
  const body = parseSearchBody(request.payload)
  if (body === undefined) {
    return { response: unableToProcessJson(h) }
  }
  if (body?.searchFieldType == null || body.primarySearchPhrase == null) {
    throw Boom.internal(
      'missing searchFieldType or primarySearchPhrase',
      request
    )
  }
  const { searchFieldType, offset, limit } = body
  const phrase = `${body.primarySearchPhrase}`
  const minLength = SEARCH_PHRASE_MIN_LENGTHS[searchFieldType]
  if (phrase.length < minLength) {
    throw Boom.badRequest(
      `bad primarySearchPhrase: ${phrase}, it must comprise ${minLength} or more characters`,
      request
    )
  }
  const secondaryPhrase =
    body.secondarySearchPhrase == null ? '' : `${body.secondarySearchPhrase}`
  const tooLong = (text) =>
    Buffer.byteLength(text) > (maxBytes[searchFieldType] ?? Infinity)
  if (
    limit < 0 ||
    tooLong(phrase) ||
    (searchFieldType === 'CUSTOMER_NAME' && tooLong(secondaryPhrase))
  ) {
    return { response: internalServerError(h) }
  }
  const size =
    limit >= 1 && limit <= SEARCH_MAX_PAGE_SIZE
      ? limit
      : SEARCH_DEFAULT_PAGE_SIZE
  // || 0 turns the -0 of a small negative offset into 0
  const page = Math.trunc((offset ?? 0) / size) || 0
  if (page < 0) {
    return { response: internalServerError(h) }
  }
  return { searchFieldType, phrase, secondaryPhrase, page, size }
}

// a page of the matches, as upstream returns most searches
export const searchPage = (matches, page, size) => {
  const data = matches.slice(page * size, (page + 1) * size)
  return {
    _data: data,
    _page: {
      number: page,
      size,
      totalPages: Math.ceil(matches.length / size),
      numberOfElements: data.length,
      totalElements: matches.length
    }
  }
}

// rows returned without paging details, as upstream describes some searches' results: page 0,
// sized to the rows, of one page
export const unpagedSearchResult = (data) => ({
  _data: data,
  _page: {
    number: 0,
    size: data.length,
    totalPages: 1,
    numberOfElements: data.length,
    totalElements: data.length
  }
})

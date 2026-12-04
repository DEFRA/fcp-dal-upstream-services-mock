import Boom from '@hapi/boom'
import {
  checkAuthenticatePersonExists,
  retrieveAuthenticateData,
  saveAuthenticateData
} from '../../factories/person/authenticate-data.factory.js'
import { unableToProcessJson } from '../../utils/search.js'
import { checkId } from '../../utils/shared-datatypes.js'

const ANSWER_FIELDS = ['date', 'event', 'location', 'email']

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

// upstream reads only application/json, in any case and with any parameters (so not e.g.
// application/json-seq)
const isApplicationJson = (request) =>
  (request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() ===
  'application/json'

// the first character of each value of the top-level object's keys, every copy of a repeated key
// included (JSON.parse keeps only the last). the text must already have parsed as an object
const topLevelValueStarts = (text) => {
  const starts = []
  let depth = 0
  let expectKey = false
  let key
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '"') {
      // a string: skip to its closing quote, past any escaped characters
      let end = i + 1
      while (text[end] !== '"') {
        end += text[end] === '\\' ? 2 : 1
      }
      if (depth === 1 && expectKey) {
        key = JSON.parse(text.slice(i, end + 1))
        expectKey = false
      }
      i = end
    } else if (char === ':' && depth === 1) {
      const valueStart = text.slice(i + 1).trimStart()[0]
      starts.push([key, valueStart])
    } else if (char === '{' || char === '[') {
      depth++
      expectKey = depth === 1
    } else if (char === '}' || char === ']') {
      depth--
    } else if (char === ',' && depth === 1) {
      expectKey = true
    }
  }
  return starts
}

// returns the body, null for an empty or null body, or undefined when upstream can't map it: it
// isn't an object, or an answer (any copy of a repeated one) is an object or array. a number or
// boolean is read as text, a number exactly as written (so 1.50 is "1.50")
const parseSecurityAnswersBody = (payload) => {
  const text = payload?.toString() ?? ''
  if (!text.trim()) {
    return null
  }
  let body
  try {
    body = JSON.parse(text, (_key, value, context) =>
      typeof value === 'number' ? context.source : value
    )
  } catch {
    return undefined
  }
  if (body === null) {
    return null
  }
  const mappable =
    isPlainObject(body) &&
    topLevelValueStarts(text).every(
      ([key, start]) =>
        !ANSWER_FIELDS.includes(key) || (start !== '{' && start !== '[')
    )
  return mappable ? body : undefined
}

export const authenticate = [
  {
    method: 'GET',
    path: '/external-auth/security-answers/{crn}',
    handler: async (request, h) => {
      const crn = request.params.crn

      // Validate the CRN format
      checkId(request, 'crn')

      // handle valid request
      const authenticateData = retrieveAuthenticateData(crn)
      if (!authenticateData) {
        return h.response().code(204) // when the answers have not yet been set
      }
      return h.response(authenticateData) // happy response with data
    }
  },
  {
    method: 'POST',
    path: '/external-auth/security-answers/{crn}',
    options: { payload: { parse: false } },
    handler: async (request, h) => {
      const crn = checkId(request, 'crn')

      // upstream checks these in this order, so an unknown CRN is a 404 whatever the body. it
      // ignores unknown fields, and saves any omitted answers as null
      checkAuthenticatePersonExists(crn)

      if (!isApplicationJson(request)) {
        return h
          .response({ code: 415, message: 'HTTP 415 Unsupported Media Type' })
          .code(415)
      }

      const body = parseSecurityAnswersBody(request.payload)
      if (body === undefined) {
        return unableToProcessJson(h)
      }
      if (body === null) {
        throw Boom.internal(`no security answers in the body for CRN ${crn}`)
      }

      saveAuthenticateData(crn, body)
      return h.response().code(200)
    }
  }
]

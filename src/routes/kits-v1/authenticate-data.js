import Boom from '@hapi/boom'
import {
  checkAuthenticatePersonExists,
  retrieveAuthenticateData,
  saveAuthenticateData
} from '../../factories/person/authenticate-data.factory.js'
import { isJsonContentType, unableToProcessJson } from '../../utils/search.js'
import { checkId } from '../../utils/shared-datatypes.js'

const ANSWER_FIELDS = ['date', 'event', 'location', 'email']

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

// returns the body, null for an empty or null body, or undefined when upstream can't map it: it
// isn't an object, or an answer is an object or array (a number or boolean is read as text)
const parseSecurityAnswersBody = (payload) => {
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
    ANSWER_FIELDS.every(
      (field) => body[field] === null || typeof body[field] !== 'object'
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

      if (!isJsonContentType(request)) {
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

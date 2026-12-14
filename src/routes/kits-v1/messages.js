import Boom from '@hapi/boom'
import { createLogger } from '../../common/helpers/logging/logger.js'
import { retrieveMessages } from '../../factories/messages.factory.js'

const logger = createLogger('messages.route')

const INT32_MAX = 2 ** 31 - 1
const INT32_MIN = -(2 ** 31)
const DEFAULT_PAGE = 1
const DEFAULT_SIZE = 50

// upstream gives a 500 for an id this long (its sign and leading zeros don't count)
const ID_MAX_DIGITS = 126

const FILTERS = [
  'archived',
  'notArchived',
  'notArchivedRead',
  'notArchivedNotRead'
]

// upstream reads the first copy of a repeated parameter, and treats an empty one as missing
const queryValue = (request, name) =>
  [request.query[name]].flat()[0] || undefined

// upstream 404s a number parameter that isn't a whole number (a sign and leading zeros are allowed)
const parseInteger = (request, name) => {
  const value = queryValue(request, name)
  if (value === undefined) {
    return undefined
  }
  if (!/^[+-]?\d+$/.test(value)) {
    throw Boom.notFound(`bad ${name}: ${value}`, request)
  }
  return BigInt(value.replace('+', ''))
}

const parseInt32 = (request, name, defaultValue) => {
  const number = parseInteger(request, name)
  if (number === undefined) {
    return defaultValue
  }
  if (number > INT32_MAX || number < INT32_MIN) {
    throw Boom.notFound(`bad ${name}: ${number}`, request)
  }
  return Number(number)
}

// returns the filter as named in FILTERS, undefined when missing, or null when upstream rejects it.
// upstream ignores its case and any space around it
const parseFilter = (request) => {
  const value = queryValue(request, 'filter')
  if (value === undefined) {
    return undefined
  }
  const filter = value.trim().toLowerCase()
  return FILTERS.find((name) => name.toLowerCase() === filter) ?? null
}

const isIdTooLong = (id) =>
  id !== undefined && `${id}`.replace('-', '').length > ID_MAX_DIGITS

export const notifications = [
  {
    method: 'GET',
    path: '/notifications',
    handler: async (request, h) => {
      // in the order upstream checks them
      const personId = parseInteger(request, 'personId')
      const organisationId = parseInteger(request, 'organisationId')
      const page = parseInt32(request, 'page', DEFAULT_PAGE)
      const size = parseInt32(request, 'size', DEFAULT_SIZE)

      const filter = parseFilter(request)
      if (filter === null) {
        const message = `query param filter must be one of [${FILTERS.join(', ')}]`
        logger.warn(message)
        return h.response({ code: 400, message }).code(400)
      }

      if (personId === undefined) {
        throw Boom.badRequest('Missing personId query parameter')
      }
      if (isIdTooLong(personId) || isIdTooLong(organisationId)) {
        throw Boom.badImplementation('personId or organisationId is too long')
      }

      // upstream calculates the offset as an int32, so a big enough page wraps around: to a negative
      // offset, which it fails on, or to one within the results
      const offset = Math.imul(Math.max(page, 1) - 1, size)
      if (offset < 0) {
        throw Boom.badImplementation(`negative offset: ${offset}`)
      }

      return h.response(
        retrieveMessages({
          personId: `${personId}`,
          organisationId:
            organisationId === undefined ? undefined : `${organisationId}`,
          filter,
          offset,
          // upstream doesn't limit the results for a size below 1
          limit: size > 0 ? size : Infinity
        })
      )
    }
  }
]

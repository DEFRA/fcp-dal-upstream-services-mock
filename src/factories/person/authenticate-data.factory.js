import Boom from '@hapi/boom'
import { crnToPersonId } from '../../factories/id-lookups.js'
import { faker, nullOrFake, safeSeed } from '../common.js'

const authenticateData = {}

// upstream returns a 500 when a memorable answer exceeds this length
const MAX_ANSWER_LENGTH = 256

// upstream's lastUpdatedOn is a date and time without a utc offset, e.g. `2026-12-04T10:28:26.570`
const toUpstreamTimestamp = (date) => date.toISOString().slice(0, 23)

// upstream reads a number or boolean answer as text
const toAnswer = (answer) => (answer == null ? null : `${answer}`)

const createAuthenticateData = (crn) => {
  const data = nullOrFake(
    () => ({
      customerReference: crn,
      memorableDate: faker.date.past().toLocaleDateString(),
      memorableEvent: faker.lorem.word({ length: { min: 5, max: 10 } }),
      memorableLocation: faker.location.city(),
      lastUpdatedOn: toUpstreamTimestamp(faker.date.recent())
    }),
    0.3
  ) ?? {
    customerReference: crn,
    memorableDate: null,
    memorableEvent: null,
    memorableLocation: null,
    lastUpdatedOn: null
  }
  authenticateData[crn] = data

  return data
}

export const retrieveAuthenticateData = (crn) => {
  if (authenticateData[crn]) {
    return authenticateData[crn]
  }

  const personId = crnToPersonId[crn]
  if (personId) {
    safeSeed(personId) // Ensure consistent data for the same person
    return nullOrFake(() => createAuthenticateData(crn))
  }

  throw Boom.notFound(`person with CRN ${crn} not found`)
}

export const checkAuthenticatePersonExists = (crn) => {
  if (!authenticateData[crn] && !crnToPersonId[crn]) {
    throw Boom.notFound(`person with CRN ${crn} not found`)
  }
}

export const saveAuthenticateData = (crn, answers = {}) => {
  checkAuthenticatePersonExists(crn)

  const date = toAnswer(answers.date)
  const event = toAnswer(answers.event)
  const location = toAnswer(answers.location)
  const tooLong = Object.entries({ date, event, location }).filter(
    ([, answer]) => answer?.length > MAX_ANSWER_LENGTH
  )
  if (tooLong.length > 0) {
    throw Boom.internal(
      `security answers longer than ${MAX_ANSWER_LENGTH} characters for CRN ${crn}: ${tooLong.map(([field]) => field).join(', ')}`
    )
  }

  // NOTE: upstream also stores `email` (SECURITY_ANSWERS.email), but it is not returned by
  // GET /external-auth/security-answers/{crn}, so it is not kept here
  authenticateData[crn] = {
    customerReference: crn,
    memorableDate: date,
    memorableEvent: event,
    memorableLocation: location,
    lastUpdatedOn: toUpstreamTimestamp(new Date())
  }

  return authenticateData[crn]
}

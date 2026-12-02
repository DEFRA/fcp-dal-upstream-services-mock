import Boom from '@hapi/boom'
import { createLogger } from '../../common/helpers/logging/logger.js'
import { personUpdateSchema } from '../../common/update-schemas.js'
import {
  crnToPersonId,
  digitalContactPartyIdToPersonId,
  orgIdLookup,
  orgIdToPersonIds,
  orgIdToSbi,
  personIdToDigitalContactPartyId,
  personIdToOrgIds,
  staticPersonData
} from '../../factories/id-lookups.js'
import {
  applyUpdates,
  defaultObjectFromSchema
} from '../../utils/applyUpdates.js'
import {
  fakeAddress,
  fakeId,
  fakeIds,
  faker,
  generateId,
  normalisePostcode,
  safeSeed
} from '../common.js'
import { retrieveOrganisation } from '../organisation/organisation.factory.js'

const logger = createLogger('person.factory')

const people = {}
const startingPersonId = 11111111
const startingCrn = 9900000000

const generatePerson = (personId, crn, overrides = {}) => {
  personId = safeSeed(personId)
  const firstName = faker.person.firstName()
  const lastName = faker.person.lastName()
  const person = {
    id: personId,
    title: faker.person.prefix(),
    otherTitle: faker.person.suffix(),
    firstName,
    middleName: faker.person.firstName(),
    lastName: lastName,
    dateOfBirth: faker.date
      .birthdate({ min: 18, max: 90, mode: 'age' })
      .getTime(),
    landline: faker.phone.number(),
    mobile: faker.phone.number(),
    email: `${firstName.toLowerCase()}.${lastName.toLowerCase()}@${faker.internet.domainName()}`,
    doNotContact: faker.datatype.boolean(),
    emailValidated: faker.datatype.boolean(),
    address: fakeAddress(),
    locked: faker.datatype.boolean(),
    confirmed: faker.datatype.boolean(),
    customerReferenceNumber: crn,
    personalIdentifiers: fakeIds(faker.number.int({ min: 0, max: 3 })).map(
      (id) => `${id}`
    ),
    deactivated: faker.datatype.boolean(),
    role: faker.helpers.arrayElement([
      'Owner or Sole Trader',
      'Key Contact',
      'Agent',
      'Director',
      'Trustee'
    ]),
    privileges: [
      'Full permission - business',
      'SUBMIT - CS APP - SA',
      'SUBMIT - CS AGREE - SA',
      'Amend - land',
      'Amend - entitlement',
      'Submit - bps',
      'SUBMIT - BPS - SA',
      'AMEND - ENTITLEMENT - SA',
      'AMEND - LAND - SA',
      'Submit - cs app',
      'Submit - cs agree',
      'ELM_APPLICATION_SUBMIT'
    ],
    lastUpdatedOn: faker.date.recent().getTime(),
    ...overrides
  }

  people[personId] = person

  return person
}

export const retrievePerson = (personId) => {
  const person = people[personId]
  if (person) {
    return person
  }

  const { crn, ...overrides } = staticPersonData[personId] ?? {}
  if (!crn) {
    logger.info(`Person with personId ${personId} not found`)
    throw Boom.notFound(`person with personId ${personId} not found`)
  }

  return generatePerson(personId, crn, overrides)
}

export const retrievePersonOrgs = (personId) => {
  const orgIds = personIdToOrgIds[personId] || []
  const orgs = orgIds.map((orgId) => {
    const org = retrieveOrganisation(orgId)
    return {
      id: orgId,
      sbi: orgIdToSbi[orgId],
      name: org.name,
      additionalSbiIds: org.additionalSbiIds,
      confirmed: org.confirmed,
      lastUpdatedOn: org.lastUpdatedOn,
      landConfirmed: org.landConfirmed,
      deactivated: org.deactivated,
      locked: org.locked
    }
  })
  return orgs
}

export const allPeople = () =>
  Object.keys(staticPersonData).map((personId) => retrievePerson(personId))

// find all the people belonging to orgs matching the search function
const peopleInOrgsWhere = (search) => {
  const orgIds = Object.keys(orgIdLookup).filter((orgId) =>
    search(retrieveOrganisation(orgId))
  )
  // only persons that exist
  const personIds = new Set(
    orgIds.flatMap((orgId) => orgIdToPersonIds[orgId] ?? [])
  )
  return [...personIds]
    .filter((personId) => personId in staticPersonData)
    .map((personId) => retrievePerson(personId))
}

// a shorter name search phrase only matches a whole surname
const WHOLE_SURNAME_PHRASE_LENGTH = 3

const personMatchers = {
  CUSTOMER_REFERENCE: (crn) =>
    crnToPersonId[crn] ? [retrievePerson(crnToPersonId[crn])] : [],
  PERSONAL_IDENTIFIER: (identifier) =>
    allPeople()
      .filter((person) => person.personalIdentifiers?.includes(identifier))
      .slice(0, 1),
  // upstream matches the start of the surname, or the whole surname for a phrase under 3
  // characters, ignoring case. a non-empty secondary phrase must also start the first name
  CUSTOMER_NAME: (name, firstName) =>
    allPeople().filter((person) => {
      const lastName = `${person.lastName ?? ''}`.toLowerCase()
      const phrase = name.toLowerCase()
      const lastNameMatches =
        phrase.length < WHOLE_SURNAME_PHRASE_LENGTH
          ? lastName === phrase
          : lastName.startsWith(phrase)
      return (
        lastNameMatches &&
        (!firstName ||
          `${person.firstName ?? ''}`
            .toLowerCase()
            .startsWith(firstName.toLowerCase()))
      )
    }),
  CUSTOMER_POSTCODE: (postcode) =>
    allPeople().filter(
      (person) =>
        person.address?.postalCode &&
        normalisePostcode(person.address.postalCode) ===
          normalisePostcode(postcode)
    ),
  VENDOR_NUMBER: (phrase) =>
    peopleInOrgsWhere((org) => org.vendorNumber?.startsWith(phrase)),
  TRADER_NUMBER: (phrase) =>
    peopleInOrgsWhere((org) => org.traderNumber?.startsWith(phrase)),
  // upstream accepts the organisation search's types here, but finds nobody by them
  SBI: () => [],
  BUSINESS_NAME: () => [],
  BUSINESS_POSTCODE: () => []
}

export const searchPeople = (searchFieldType, searchPhrase, secondaryPhrase) =>
  personMatchers[searchFieldType](searchPhrase, secondaryPhrase)

const normaliseName = (name) => `${name ?? ''}`.trim().toLowerCase()
// en-CA formats dates as YYYY-MM-DD
const londonDateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/London',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
})
/**
 * Convert a date to its calendar day in London, as an ISO 8601 date string (YYYY-MM-DD).
 * Dates of birth are often stored as midnight UK time, which is 23:00 UTC the day before during
 * British Summer Time, so the UTC date would be a day early. A date-only string such as '1990-05-15'
 * is parsed as midnight UTC, which is always the same day in London.
 *
 * @param {number|string} dateOrMillis - Milliseconds since the epoch, or a date string `Date` can parse
 * @returns {string|null} The date as YYYY-MM-DD, or null if the value is missing, of another type, or not a valid date
 * @example
 * toDateOnly('1990-05-14T23:00:00.000Z') // '1990-05-15'
 * toDateOnly(null) // null
 */
const toDateOnly = (dateOrMillis) => {
  const date = new Date(dateOrMillis)
  return !['number', 'string'].includes(typeof dateOrMillis) ||
    Number.isNaN(date.getTime())
    ? null
    : londonDateFormat.format(date)
}

/**
 * Find an existing person matching the supplied details, for POST /person/check/duplicates.
 * A match requires the same first name, last name (both case-insensitive), date of birth
 * (same calendar day), mobile and landline (both exact). A missing date of birth or phone number
 * only matches a person who has none. The person with the supplied id, if any, is never matched against itself,
 * and deactivated people are never matched.
 * @param {object} details
 * @param {number} [details.id] - id of the person being checked
 * @param {string} details.firstName
 * @param {string} details.lastName
 * @param {number|string} details.dateOfBirth - epoch millis or date-time string
 * @param {string} [details.mobile]
 * @param {string} [details.landline]
 * @returns the matching person, or undefined if there is no match
 */
export const findDuplicatePerson = ({
  id,
  firstName,
  lastName,
  dateOfBirth,
  mobile = null,
  landline = null
} = {}) => {
  const first = normaliseName(firstName)
  const last = normaliseName(lastName)
  const dob = toDateOnly(dateOfBirth)
  if (!first || !last || (dateOfBirth != null && !dob)) {
    return undefined
  }

  return allPeople().find(
    (person) =>
      `${person.id}` !== `${id}` &&
      !person.deactivated &&
      normaliseName(person.firstName) === first &&
      normaliseName(person.lastName) === last &&
      toDateOnly(person.dateOfBirth) === dob &&
      (person.mobile ?? null) === mobile &&
      (person.landline ?? null) === landline
  )
}

export const updatePerson = (personId, updatesToPerson) => {
  const person = retrievePerson(personId)
  const updatedPerson = applyUpdates(personUpdateSchema, person, {
    ...updatesToPerson,
    // upstream clears doNotContact to false when it is null, as when it is missing
    doNotContact: updatesToPerson.doNotContact ?? false,
    // upstream keeps the address when it is missing or null
    address: updatesToPerson.address ?? person.address
  })

  // A changed email address invalidates the PartyDigitalContact record - it must be
  // re-verified via POST /external-auth/email-validation/validate-email before it is trusted again.
  // Matched case-insensitively, consistent with GET /person/{email}/validateEmail.
  if (updatedPerson.email?.toLowerCase() !== person.email?.toLowerCase()) {
    if (updatedPerson.email) ensureDigitalContactPartyId(personId)

    updatedPerson.emailValidated = false
  }

  people[personId] = updatedPerson
  return updatedPerson
}

export const markPersonEmailValidated = (crn, email) => {
  const personId = crnToPersonId[crn]
  if (!personId) {
    return
  }

  const person = retrievePerson(personId)
  // Validating an email address also makes it the person's email address
  if (email) {
    person.email = email
  }
  person.emailValidated = true
}

export const lockPerson = (personId, locked = true) => {
  const person = allPeople().find((person) => person.id === personId)
  if (!person) {
    throw Boom.notFound(`Person not found`)
  }
  person.locked = locked
}

export const unlockPerson = (personId) => lockPerson(personId, false)

export const deactivatePerson = (personId) => {
  const person = allPeople().find((person) => person.id === personId)
  if (!person) {
    throw Boom.notFound(`Person not found`)
  }
  person.deactivated = true
}

export const createPerson = (payload = {}) => {
  const usedPersonIds = [
    ...Object.keys(staticPersonData),
    ...Object.keys(people)
  ].map(Number)
  const usedCrns = [
    ...Object.values(staticPersonData).map(({ crn }) => Number(crn)),
    ...Object.values(people).map(({ customerReferenceNumber }) =>
      Number(customerReferenceNumber)
    )
  ]

  const generatedPersonId = generateId(startingPersonId, usedPersonIds)
  const generatedCrn = generateId(startingCrn, usedCrns)

  const schemaDefaults = defaultObjectFromSchema(personUpdateSchema)
  // addressTypeId isn't updatable so it's absent from the update schema, but every stored
  // address must carry it - seed it here so applyUpdates preserves it as null.
  const defaultPerson = {
    ...schemaDefaults,
    address: { ...schemaDefaults.address, addressTypeId: null }
  }

  // Coerced and filtered the same way as updatePerson, so only personUpdateSchema fields are
  // taken from the payload - id and customerReferenceNumber stay as allocated above.
  const person = {
    ...applyUpdates(personUpdateSchema, defaultPerson, payload),
    id: generatedPersonId,
    customerReferenceNumber: `${generatedCrn}`,
    emailValidated: false,
    locked: false,
    deactivated: false,
    confirmed: true,
    role: null,
    privileges: [],
    personalIdentifiers: [],
    lastUpdatedOn: Date.now()
  }
  const { id, customerReferenceNumber } = person

  people[id] = person
  crnToPersonId[customerReferenceNumber] = `${id}`
  personIdToOrgIds[id] = []
  staticPersonData[id] = { crn: customerReferenceNumber }

  if (person.email) {
    ensureDigitalContactPartyId(id)
  }

  return `${customerReferenceNumber}`
}

export const ensureDigitalContactPartyId = (personId) => {
  if (!personIdToDigitalContactPartyId[personId]) {
    safeSeed([personId, 'partyDigitalContactId'])
    const digitalContactPartyId = fakeId()
    personIdToDigitalContactPartyId[personId] = digitalContactPartyId
    digitalContactPartyIdToPersonId[digitalContactPartyId] = `${personId}`
  }
}

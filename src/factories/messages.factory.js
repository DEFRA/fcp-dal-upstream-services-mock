import { fakeId, faker, nullOrFake, safeSeed } from './common.js'
import { orgIdLookup, personIdToOrgIds } from './id-lookups.js'

const businessPersonMessages = {}
const maxYearsInPast = 4

const createMessageMock = (orgId, personId, overrides = {}) => {
  const archivedAt = nullOrFake(
    () =>
      Number.parseInt(faker.date.past(maxYearsInPast).getTime() / 1000) * 1000
  )

  const readAt = nullOrFake(
    () =>
      Number.parseInt(faker.date.past(maxYearsInPast).getTime() / 1000) * 1000
  )

  const message = {
    id: fakeId(),
    personId,
    organisationId: orgId,
    messageId: fakeId(),
    readAt,
    // upstream only ever returns nulls for read and archive: they are set by its update endpoint
    read: null,
    archivedAt,
    archive: null,
    createdAt: faker.date
      .past(readAt ? { refDate: readAt } : undefined)
      .getTime(),
    title: faker.lorem.sentence({ min: 3, max: 10 }),
    body: `<p>${faker.lorem.sentence()}</p>`,
    category: 'OrganisationLevel',
    bespokeNotificationId: null,
    ...overrides
  }
  return message
}

const generateMessages = (orgId, personId, overrides) =>
  Array.from(
    overrides ?? new Array(faker.number.int({ min: 0, max: 10 })),
    (messageOverrides) => createMessageMock(orgId, personId, messageOverrides)
  )

const generateBusinessPersonMessages = (orgId, personId) => {
  safeSeed([orgId, personId])
  const batches = faker.number.int({ min: 1, max: 3 })

  const { customers } = orgIdLookup[orgId] ?? {}
  const staticMessages = customers?.find(
    (c) => personId === (typeof c === 'number' ? c : c?.personId)
  )?.messages

  // static messages are the complete list
  if (staticMessages) {
    return generateMessages(orgId, personId, staticMessages)
  }

  // the first batch continues from the seed above, and each later batch has its own, which keeps
  // the messages generated for a person and business stable
  const messages = generateMessages(orgId, personId)
  for (let batch = 2; batch <= batches; batch++) {
    safeSeed([orgId, personId, batch])
    messages.push(...generateMessages(orgId, personId))
  }
  return messages
}

const retrieveBusinessPersonMessages = (orgId, personId) => {
  const cacheKey = `${orgId}-${personId}`
  businessPersonMessages[cacheKey] ??= generateBusinessPersonMessages(
    orgId,
    personId
  )
  return businessPersonMessages[cacheKey]
}

const isArchived = ({ archivedAt }) => archivedAt !== null
const isRead = ({ readAt }) => readAt !== null

const filters = {
  archived: isArchived,
  notArchived: (message) => !isArchived(message),
  notArchivedRead: (message) => !isArchived(message) && isRead(message),
  notArchivedNotRead: (message) => !isArchived(message) && !isRead(message)
}

// upstream returns no messages, rather than an error, when the person or organisation doesn't exist
// or they aren't linked
export const retrieveMessages = ({
  personId,
  organisationId,
  filter,
  offset,
  limit
}) => {
  const orgIds = (personIdToOrgIds[personId] ?? []).filter(
    (orgId) => organisationId === undefined || `${orgId}` === organisationId
  )
  const messages = orgIds.flatMap((orgId) =>
    retrieveBusinessPersonMessages(orgId, Number(personId))
  )
  const matches = filter ? messages.filter(filters[filter]) : messages

  return {
    // newest first
    notifications: matches
      .toSorted((a, b) => b.createdAt - a.createdAt || b.id - a.id)
      .slice(offset, offset + limit),
    // the result count is for every page. the read and unread counts are too, but they leave out
    // archived messages whatever the filter is
    resultCount: matches.length,
    readCount: messages.filter(filters.notArchivedRead).length,
    unreadCount: messages.filter(filters.notArchivedNotRead).length
  }
}

import { internal } from '@hapi/boom'
import { orgIdToSbi } from '../id-lookups.js'
import { getLandParcels } from '../common-land.js'
import { faker, safeSeed } from '../common.js'
import { pointOnSurface } from './grid-reference.js'

const land = {}

const generateParcels = (geometries) => {
  return geometries.map(({ parcel }) => {
    const validFrom = faker.date
      .past({ refDate: new Date('2025-01-01') })
      .getTime()
    const validTo =
      validFrom + faker.number.int({ min: 1, max: 3 }) * 24 * 60 * 60 * 1000
    return {
      id: parcel.id,
      sheetId: parcel.properties.sheetId,
      parcelId: parcel.properties.parcelId,
      area: Number.parseFloat(parcel.properties.area),
      pendingDigitisation: faker.datatype.boolean(0.1),
      validFrom,
      validTo
    }
  })
}

const generateCoversSummary = (covers = []) => {
  // Initialize summary map with required codes and names
  const summaryMap = {
    110: { code: '110', name: 'Arable Land', area: 0 },
    130: { code: '130', name: 'Permanent Grassland', area: 0 },
    140: { code: '140', name: 'Permanent Crops', area: 0 }
  }

  covers.forEach(({ properties }) => {
    const { code, area } = properties
    if (summaryMap[code]) {
      summaryMap[code].area += Number.parseFloat(area)
    }
  })

  // Round areas to 2 decimal places
  return Object.values(summaryMap).map((item) => ({
    ...item,
    area: Number.parseFloat(item.area.toFixed(2))
  }))
}

const createLand = (orgId) => {
  safeSeed(orgId)
  const parcelDatas = getLandParcels(orgId)
  const parcelsDetailsGeo = parcelDatas.map((parcel) => ({ parcel }))
  const parcels = generateParcels(parcelsDetailsGeo)
  const covers = Object.fromEntries(
    parcelDatas.map((parcel) => [
      `${parcel.properties.sheetId}-${parcel.properties.parcelId}`,
      parcel.covers ?? []
    ])
  )
  const coversSummary = generateCoversSummary(Object.values(covers).flat())

  const landData = {
    parcelsDetailsGeo,
    parcels,
    covers,
    coversSummary
  }
  land[orgId] = landData
  return landData
}

const retrieveOrgLand = (orgId) => {
  if (!orgIdToSbi[orgId]) {
    // Don't create land for non-existent orgs
    // But don't throw error as the API generally returns empty arrays
    return {
      parcelsDetailsGeo: [],
      parcels: [],
      covers: [],
      coversSummary: []
    }
  }
  return land[orgId] ?? createLand(orgId)
}

export const retrieveParcels = (orgId) => {
  const { parcels } = retrieveOrgLand(orgId)
  return parcels.map(
    ({ id, sheetId, parcelId, area, pendingDigitisation }) => ({
      id,
      sheetId,
      parcelId,
      area,
      pendingDigitisation
    })
  )
}

export const retrieveParcelDetails = (orgId) => {
  const { parcels } = retrieveOrgLand(orgId)
  return parcels.map(({ sheetId, parcelId, validTo, validFrom }) => ({
    sheetId,
    parcelId,
    validTo,
    validFrom
  }))
}

export const retrieveCovers = (orgId, sheetId, parcelId, includeGeometries) => {
  const { covers: orgCovers } = retrieveOrgLand(orgId)
  // API returns empty array if no covers found even if invalid parcel reference
  const covers = orgCovers[`${sheetId}-${parcelId}`] || []

  const features = includeGeometries
    ? covers
    : covers.map((cover) => ({ ...cover, geometry: null }))

  return {
    type: 'FeatureCollection',
    features
  }
}

// The org's parcels, filtered by group if one is given. Like upstream, a group matches the
// parcels whose sheetId starts with it: SS7607 is in SS, SS7, SS76, SS760 and SS7607. So a
// 4-character group such as SS76 is a strip 1 km wide and 100 km tall, not a 10 km square.
const retrieveParcelsInGroup = (orgId, group) => {
  const { parcelsDetailsGeo } = retrieveOrgLand(orgId)
  const parcels = parcelsDetailsGeo.map(({ parcel }) => parcel)
  return group
    ? parcels.filter((parcel) =>
        // A hand-written parcel might not have a sheetId
        (parcel.properties.sheetId ?? '').startsWith(group)
      )
    : parcels
}

const roundTo8dp = (value) => Math.round(value * 100_000_000) / 100_000_000

// A point inside each parcel (already rounded to 4 dp), so it's always in the parcel's own
// sheet. A parcel with no geometry has no centroid, so it's left out.
export const retrieveParcelCentroids = (orgId, { group } = {}) =>
  retrieveParcelsInGroup(orgId, group)
    .map((parcel) => pointOnSurface(parcel.geometry))
    .filter((point) => point !== null)
    .map(([x, y]) => ({ x, y }))

// One feature per group of the org's parcels, where a parcel's group is the first groupSize
// characters of its sheetId (so groupSize 2 gives SS, 4 gives SS76, 6 gives SS7607). Each
// feature's point is the average of its parcels' centroids (the points /centroids returns).
// Groups are sorted by groupId. Parcels with no geometry have no centroid, so aren't counted.
export const retrieveGroupCentroids = (orgId, { groupSize }) => {
  const groups = new Map()
  for (const parcel of retrieveParcelsInGroup(orgId)) {
    const point = pointOnSurface(parcel.geometry)
    if (point === null) {
      continue
    }
    const [x, y] = point
    const groupId = (parcel.properties.sheetId ?? '').slice(0, groupSize)
    const group = groups.get(groupId) ?? { x: 0, y: 0, count: 0 }
    group.x += x
    group.y += y
    group.count++
    groups.set(groupId, group)
  }
  return {
    features: [...groups]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([groupId, { x, y, count }]) => ({
        groupId,
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [roundTo8dp(x / count), roundTo8dp(y / count)]
        },
        properties: { featureCount: String(count) }
      }))
  }
}

// True if a bbox ([minX, minY, maxX, maxY]) is all zeros, which upstream treats as "everywhere"
const isEverywhere = (bbox) => bbox.every((value) => value === 0)

// True if the parcel's centroid (the same point /centroids returns, always inside the parcel)
// is in the bbox. The bottom and left edges are in the bbox but the top and right aren't, so
// each parcel is in exactly one of a set of tiles that share edges, even a parcel that
// crosses a tile edge.
// A parcel with no geometry has no centroid, so it's in no bbox.
const centroidInBbox = (geometry, [minX, minY, maxX, maxY]) => {
  const point = pointOnSurface(geometry)
  if (point === null) {
    return false
  }
  const [x, y] = point
  return x >= minX && x < maxX && y >= minY && y < maxY
}

export const retrieveParcelGeometries = (orgId, { group, bbox } = {}) => {
  const parcels = retrieveParcelsInGroup(orgId, group)
  const inBbox =
    !bbox || isEverywhere(bbox)
      ? parcels
      : parcels.filter((parcel) => centroidInBbox(parcel.geometry, bbox))
  return {
    features: inBbox.map((parcel) => ({
      id: parcel.id,
      type: 'Feature',
      geometry: parcel.geometry,
      properties: {
        sheetId: parcel.properties.sheetId,
        parcelId: parcel.properties.parcelId,
        area: String(parcel.properties.area),
        pendingDigitisation: String(parcel.properties.pendingDigitisation)
      }
    }))
  }
}

export const retrieveCoversSummary = (orgId) => {
  // Strangely this API does actually throw an error for non-existent orgId
  if (!orgIdToSbi[orgId]) {
    throw internal('Org not found')
  }
  const { coversSummary } = retrieveOrgLand(orgId)
  return coversSummary
}

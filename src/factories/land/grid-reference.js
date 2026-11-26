// British National Grid (EPSG:27700) helpers used to give parcels a sheetId and parcelId
// that match where their geometry actually is, as real parcel references do:
//   sheetId  - the 1 km grid square containing the parcel, e.g. SS7607
//   parcelId - the parcel's position within that square to 10 m, as 2 easting digits then
//              2 northing digits, e.g. 9466 for (276944, 107665)
// Both are taken from a point guaranteed to lie inside the parcel (its point-on-surface).

const GRID_WIDTH = 700_000
const GRID_HEIGHT = 1_300_000
const SQUARE = 100_000

/**
 * Builds the grid reference of the square containing a point.
 * @param {number} easting - Easting in metres
 * @param {number} northing - Northing in metres
 * @param {number} digits - Digits per axis: 0 = 100 km (SS), 1 = 10 km (SS70), 2 = 1 km (SS7607)...
 * @returns {string|null} The grid reference, or null if the point is outside the grid
 */
export const gridReference = (easting, northing, digits) => {
  if (
    easting < 0 ||
    easting >= GRID_WIDTH ||
    northing < 0 ||
    northing >= GRID_HEIGHT
  ) {
    return null
  }
  const e100 = Math.floor(easting / SQUARE)
  const n100 = Math.floor(northing / SQUARE)

  // Standard OS letter scheme: a 500 km square letter then a 100 km square letter
  let l1 = 19 - n100 - ((19 - n100) % 5) + Math.floor((e100 + 10) / 5)
  let l2 = (((19 - n100) * 5) % 25) + (e100 % 5)
  // The grid skips the letter I
  if (l1 > 7) l1++
  if (l2 > 7) l2++
  const letters = String.fromCodePoint(l1 + 65, l2 + 65)

  const metres = SQUARE / 10 ** digits
  const within = (value) =>
    String(Math.floor((value % SQUARE) / metres)).padStart(digits, '0')
  return digits === 0
    ? letters
    : `${letters}${within(easting)}${within(northing)}`
}

const ringCentroid = (ring) => {
  let cx = 0
  let cy = 0
  let area = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const cross = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
    area += cross
    cx += (ring[j][0] + ring[i][0]) * cross
    cy += (ring[j][1] + ring[i][1]) * cross
  }
  return [cx / (3 * area), cy / (3 * area)]
}

const ringArea = (ring) => {
  let sum = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
  }
  return Math.abs(sum / 2)
}

const pointInRing = ([x, y], ring) => {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside
    }
  }
  return inside
}

const pointInPolygon = (point, [exterior, ...holes]) =>
  pointInRing(point, exterior) &&
  !holes.some((hole) => pointInRing(point, hole))

// The centroid when it's inside the polygon, otherwise the middle of the widest inside span
// of a horizontal line through the centroid (for L-shapes, holes, etc.)
const polygonPointOnSurface = (rings) => {
  const centroid = ringCentroid(rings[0])
  if (pointInPolygon(centroid, rings)) {
    return centroid
  }

  const y = centroid[1]
  const crossings = []
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]
      const [xj, yj] = ring[j]
      if (yi > y !== yj > y) {
        crossings.push(xi + ((y - yi) * (xj - xi)) / (yj - yi))
      }
    }
  }
  crossings.sort((a, b) => a - b)
  let best = [crossings[0], crossings[1]]
  for (let i = 2; i + 1 < crossings.length; i += 2) {
    if (crossings[i + 1] - crossings[i] > best[1] - best[0]) {
      best = [crossings[i], crossings[i + 1]]
    }
  }
  return [(best[0] + best[1]) / 2, y]
}

// Geometries are shared between parcels (and orgs), so cache each one's point
const pointCache = new WeakMap()

/**
 * Finds a point guaranteed to lie inside a Polygon or MultiPolygon (inside its largest
 * polygon, for a MultiPolygon).
 * @param {{type: string, coordinates: Array}} geometry - GeoJSON Polygon or MultiPolygon
 * @returns {number[]} The point as [easting, northing]
 */
export const pointOnSurface = (geometry) => {
  if (!pointCache.has(geometry)) {
    const polygons =
      geometry.type === 'MultiPolygon'
        ? geometry.coordinates
        : [geometry.coordinates]
    const largest = polygons.reduce((a, b) =>
      ringArea(b[0]) > ringArea(a[0]) ? b : a
    )
    pointCache.set(geometry, polygonPointOnSurface(largest))
  }
  return pointCache.get(geometry)
}

/**
 * Works out a parcel's sheetId and parcelId from its geometry.
 * @param {{type: string, coordinates: Array}} geometry - GeoJSON Polygon or MultiPolygon in EPSG:27700
 * @returns {{sheetId: string, parcelId: string}} The parcel reference, e.g. SS7607 / 9466
 */
export const parcelReference = (geometry) => {
  const [easting, northing] = pointOnSurface(geometry)
  const tensOfMetres = (value) =>
    String(Math.floor((value % 1000) / 10)).padStart(2, '0')
  return {
    sheetId: gridReference(easting, northing, 2),
    parcelId: `${tensOfMetres(easting)}${tensOfMetres(northing)}`
  }
}

// A sheetId: two letters, two easting digits, then two northing digits, e.g. SS7607
const SHEET_ID_PATTERN = /^([A-Z]{2})(\d{2})(\d{2})$/

/**
 * Works out which group (national grid square) of a given size a sheet lies in. Like any grid
 * reference, a coarser square keeps the first digits of the easting and of the northing:
 * sheet SS7607 is in SS (100 km), SS70 (10 km) and SS7607 (1 km).
 * @param {string} sheetId - A 1 km sheet reference, e.g. SS7607
 * @param {number} groupSize - Length of the group reference: 2, 4 or 6
 * @returns {string|null} The group, or null for a sheetId that isn't a grid reference or a
 * group size that isn't 2, 4 or 6
 */
export const groupOfSheet = (sheetId, groupSize) => {
  const match = SHEET_ID_PATTERN.exec(sheetId)
  if (!match || ![2, 4, 6].includes(groupSize)) {
    return null
  }
  const [, letters, easting, northing] = match
  const digits = (groupSize - 2) / 2
  return `${letters}${easting.slice(0, digits)}${northing.slice(0, digits)}`
}

/**
 * Calculates the area of a Polygon or MultiPolygon, less any holes.
 * @param {{type: string, coordinates: Array}} geometry - GeoJSON Polygon or MultiPolygon in EPSG:27700
 * @returns {number} Area in hectares
 */
export const areaHectares = (geometry) => {
  const polygons =
    geometry.type === 'MultiPolygon'
      ? geometry.coordinates
      : [geometry.coordinates]
  const squareMetres = polygons.reduce(
    (sum, [exterior, ...holes]) =>
      sum +
      ringArea(exterior) -
      holes.reduce((total, hole) => total + ringArea(hole), 0),
    0
  )
  return squareMetres / 10_000
}

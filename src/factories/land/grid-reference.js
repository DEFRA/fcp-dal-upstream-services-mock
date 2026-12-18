// British National Grid (EPSG:27700) helpers used to give parcels a sheetId and parcelId
// that match where their geometry actually is, as real parcel references do:
//   sheetId  - the 1 km grid square containing the parcel, e.g. SS7607
//   parcelId - the parcel's position within that square to 10 m, as 2 easting digits then
//              2 northing digits, e.g. 9466 for (276944, 107665)
// Both are taken from a point guaranteed to lie inside the parcel (its point-on-surface).

/**
 * Width of the whole grid in metres (7 of the 100 km squares). Points outside it have no
 * grid reference.
 */
const GRID_WIDTH_M = 700_000
/**
 * Height of the whole grid in metres (13 of the 100 km squares). Points outside it have no
 * grid reference.
 */
const GRID_HEIGHT_M = 1_300_000

/**
 * Side of a 100 km grid square in metres: the square a reference's two letters name
 * (e.g. SS).
 */
const SQUARE_M = 100_000

/**
 * The 25 grid letters, in order: A is the top-left square of a 5×5 grid and Z the
 * bottom-right. The grid skips the letter I.
 */
const GRID_LETTERS = 'ABCDEFGHJKLMNOPQRSTUVWXYZ'

/**
 * Letters along each side of the 5×5 letter grid. Also the number of 100 km squares along
 * each side of a 500 km square, since the second letter picks one of those.
 */
const LETTERS_PER_SIDE = 5

/**
 * The row of 100 km squares at the top of the letter grid, counted up from the grid's
 * origin. The origin is the south-west corner of the 500 km square S, which is in the 4th
 * row of 500 km squares from the top. So 4 × 5 = 20 rows of 100 km squares lie north of
 * it, numbered 0-19, with 19 at the top.
 */
const TOP_ROW = 19

/**
 * Columns of 100 km squares between the letter grid's west edge and the grid's origin. S is
 * in the 3rd column of 500 km squares, so 2 × 5 = 10 columns lie west of the origin.
 */
const ORIGIN_COLUMN = 10

/**
 * Builds the grid reference of the square containing a point.
 * @param {number} easting - Easting in metres
 * @param {number} northing - Northing in metres
 * @param {number} digits - Digits per axis: 0 = 100 km (SS), 1 = 10 km (SS70), 2 = 1 km (SS7607)...
 * @returns {string|null} The grid reference, or null if the point is outside the grid
 */
export const gridReference = (easting, northing, digits) => {
  // Written so that NaN is outside the grid too
  if (
    !(easting >= 0 && easting < GRID_WIDTH_M) ||
    !(northing >= 0 && northing < GRID_HEIGHT_M)
  ) {
    return null
  }
  // Which 100 km square the point is in, counting from the grid's origin (south-west of the
  // Isles of Scilly): e100 is the column (0-6, west to east) and n100 the row (0-12, south
  // to north). For SS7607 (276944, 107665) they're 2 and 1.
  const e100 = Math.floor(easting / SQUARE_M)
  const n100 = Math.floor(northing / SQUARE_M)

  // Standard OS letter scheme: a 500 km square letter then a 100 km square letter, based on
  // Chris Veness's OsGridRef.toString()
  // (https://www.movable-type.co.uk/scripts/latlong-os-gridref.html, MIT licence).
  // The same 100 km square, counted from the letter grid's top-left corner instead
  const row = TOP_ROW - n100
  const column = e100 + ORIGIN_COLUMN
  // The first letter is the 500 km square containing it, and the second letter its position
  // within that 500 km square
  const l1 =
    Math.floor(row / LETTERS_PER_SIDE) * LETTERS_PER_SIDE +
    Math.floor(column / LETTERS_PER_SIDE)
  const l2 =
    (row % LETTERS_PER_SIDE) * LETTERS_PER_SIDE + (column % LETTERS_PER_SIDE)
  const letters = GRID_LETTERS[l1] + GRID_LETTERS[l2]

  const metres = SQUARE_M / 10 ** digits
  const within = (value) =>
    String(Math.floor((value % SQUARE_M) / metres)).padStart(digits, '0')
  return digits === 0
    ? letters
    : `${letters}${within(easting)}${within(northing)}`
}

/**
 * Finds the centroid (centre of mass) of a ring, using the shoelace formula. Works for
 * either winding direction. It may lie outside the ring if the ring isn't convex.
 * @param {number[][]} ring - Ring of [easting, northing] points, which needn't be closed
 * @returns {number[]} The centroid as [easting, northing], or [NaN, NaN] for a zero-area ring
 */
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

/**
 * Works out the area enclosed by a ring, using the shoelace formula.
 * @param {number[][]} ring - Ring of [easting, northing] points, which needn't be closed
 * @returns {number} The area in square metres, always positive whatever the winding direction
 */
const ringArea = (ring) => {
  let sum = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
  }
  return Math.abs(sum / 2)
}

/**
 * Checks whether a point is inside a ring, by casting a ray to the right and counting how
 * many edges it crosses (an odd count means inside). A point exactly on an edge may give
 * either answer.
 * @param {number[]} point - The point as [easting, northing]
 * @param {number[][]} ring - Ring of [easting, northing] points, which needn't be closed
 * @returns {boolean} True if the point is inside the ring
 */
const pointInRing = ([x, y], ring) => {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside
    }
  }
  return inside
}

const pointInPolygon = (point, [exterior, ...holes]) =>
  pointInRing(point, exterior) &&
  !holes.some((hole) => pointInRing(point, hole))

/**
 * Finds a point inside a polygon. This is the exterior ring's centroid when that's inside
 * the polygon (and not in a hole). Otherwise, for L-shapes, holes and so on, it's the middle
 * of the widest inside span of a horizontal line through the centroid.
 * @param {number[][][]} rings - Polygon rings: the exterior first, then any holes
 * @returns {number[]} The point as [easting, northing]. A zero-area exterior has no centroid
 * or inside, so this falls back to the exterior's first vertex
 */
const polygonPointOnSurface = (rings) => {
  const fallback = rings[0][0]
  if (ringArea(rings[0]) === 0) {
    return fallback
  }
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
      if ((yi > y) !== (yj > y)) {
        crossings.push(xi + ((y - yi) * (xj - xi)) / (yj - yi))
      }
    }
  }
  if (crossings.length < 2) {
    return fallback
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
 * Rounds a coordinate to 8 decimal places, as upstream's /centroids and /centroids/groups
 * return them.
 * @param {number} value - Coordinate in metres
 * @returns {number} The coordinate rounded to 8 decimal places
 */
export const roundTo8dp = (value) =>
  Math.round(value * 100_000_000) / 100_000_000

/**
 * Checks whether a value is a GeoJSON position: an array whose first two items are numbers
 * (easting and northing). Any further items, such as a height, are allowed. NaN counts as a
 * number here, so it's treated as outside the grid later rather than rejected.
 * @param {*} position - Value to check
 * @returns {boolean} True if it's an [easting, northing, ...] array
 */
const isPosition = (position) =>
  Array.isArray(position) &&
  position.length >= 2 &&
  typeof position[0] === 'number' &&
  typeof position[1] === 'number'

/**
 * Checks whether a value is a GeoJSON Polygon's coordinates: a non-empty array of rings (the
 * exterior first, then any holes), each a non-empty array of positions. Rings aren't checked
 * for being closed or having at least 4 positions, since pointOnSurface copes without that.
 * @param {*} rings - Value to check
 * @returns {boolean} True if it's a non-empty array of non-empty rings of positions
 */
const isPolygon = (rings) =>
  Array.isArray(rings) &&
  rings.length > 0 &&
  rings.every(
    (ring) => Array.isArray(ring) && ring.length > 0 && ring.every(isPosition)
  )

/**
 * Gets a geometry's polygons, if it's a well-formed Polygon or MultiPolygon.
 * @param {{type: string, coordinates: Array}} [geometry] - GeoJSON geometry
 * @returns {number[][][][]|null} Each polygon's rings, or null for any other type, or
 * for empty or malformed coordinates
 */
const polygonsOf = (geometry) => {
  const polygons =
    geometry?.type === 'MultiPolygon'
      ? geometry.coordinates
      : geometry?.type === 'Polygon'
        ? [geometry.coordinates]
        : null
  return Array.isArray(polygons) &&
    polygons.length > 0 &&
    polygons.every(isPolygon)
    ? polygons
    : null
}

/**
 * Finds a point guaranteed to lie inside a Polygon or MultiPolygon (inside its largest
 * polygon, for a MultiPolygon). It's rounded to 8 decimal places, as upstream's /centroids
 * returns it, so the sheetId, parcelId, /centroids and the bbox filter all use the same point.
 * @param {{type: string, coordinates: Array}} [geometry] - GeoJSON Polygon or MultiPolygon
 * @returns {number[]|null} The point as [easting, northing], or null if there's no geometry,
 * it's another type (Point, LineString...), or its coordinates are empty or malformed
 */
export const pointOnSurface = (geometry) => {
  if (!geometry || typeof geometry !== 'object') {
    return null
  }
  if (!pointCache.has(geometry)) {
    const polygons = polygonsOf(geometry)
    const largest = polygons?.reduce(
      (a, b) => (ringArea(b[0]) > ringArea(a[0]) ? b : a),
      polygons[0]
    )
    pointCache.set(
      geometry,
      largest ? polygonPointOnSurface(largest).map(roundTo8dp) : null
    )
  }
  return pointCache.get(geometry)
}

/**
 * Works out a parcel's sheetId and parcelId from its geometry.
 * @param {{type: string, coordinates: Array}} [geometry] - GeoJSON Polygon or MultiPolygon in EPSG:27700
 * @returns {{sheetId: string, parcelId: string}|null} The parcel reference, e.g. SS7607 / 9466,
 * or null if the geometry has no point (see pointOnSurface)
 * @throws {Error} If the parcel isn't on the British National Grid
 */
export const parcelReference = (geometry) => {
  const point = pointOnSurface(geometry)
  if (point === null) {
    return null
  }
  const [easting, northing] = point
  const sheetId = gridReference(easting, northing, 2)
  if (sheetId === null) {
    throw new Error(
      `Parcel at (${easting}, ${northing}) is outside the British National Grid`
    )
  }
  const tensOfMetres = (value) =>
    String(Math.floor((value % 1000) / 10)).padStart(2, '0')
  return {
    sheetId,
    parcelId: `${tensOfMetres(easting)}${tensOfMetres(northing)}`
  }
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

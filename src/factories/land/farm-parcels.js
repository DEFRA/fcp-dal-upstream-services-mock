// Generates synthetic, non-overlapping field parcels in British National Grid (EPSG:27700),
// deterministically (the same seed gives the same parcels), without faker so the output is
// stable whatever else uses faker.
//
// Parcels are grouped into farms scattered around rural areas of England. Each farm is a
// jittered grid of fields: neighbouring fields share the jittered grid corners, then each is
// shrunk slightly towards its centre to leave a hedge gap and given gently wobbling edges.
// Some fields span two grid cells, and some cells are left empty, so farms look irregular.
// Farms never overlap each other, so no parcels overlap.

// Rough centres of rural areas in England (as in scripts/generate-geometries.js)
const ANCHORS = [
  [280000, 110000], // mid Devon
  [370000, 100000], // Dorset
  [340000, 135000], // Somerset Levels
  [400000, 150000], // Wiltshire
  [400000, 215000], // Cotswolds
  [350000, 240000], // Herefordshire
  [350000, 300000], // Shropshire
  [360000, 365000], // Cheshire
  [470000, 310000], // Leicestershire
  [540000, 280000], // Cambridgeshire
  [610000, 260000], // Suffolk
  [600000, 310000], // Norfolk
  [510000, 370000], // Lincolnshire
  [490000, 460000], // Yorkshire Wolds
  [440000, 470000], // North Yorkshire
  [350000, 440000], // Lancashire
  [360000, 530000], // Eden Valley
  [400000, 590000], // Northumberland
  [590000, 150000] // Kent
]

const SCATTER_METRES = 15_000 // how far farms can sit from their anchor
const FARM_GAP_METRES = 100 // minimum gap between farms
const HEDGE_METRES = 4 // gap between neighbouring fields
const WOBBLE_METRES = 1.5 // maximum sideways wobble of a field edge
const JITTER = 0.18 // grid corner jitter, as a fraction of the cell size
const EMPTY_CELL_PROBABILITY = 0.15
const DOUBLE_FIELD_PROBABILITY = 0.2
// Points per field edge. With 4-6 edges this gives a median of ~85 vertices per field, in
// line with real parcels, so each parcel adds ~2.1KB to a geometries response.
const MIN_EDGE_SEGMENTS = 8
const MAX_EDGE_SEGMENTS = 33
// Farms placed in a row that may overlap an existing farm before giving up, so asking for
// more parcels than fit around the anchors fails instead of looping forever
const MAX_FARM_ATTEMPTS = 1000

/**
 * Creates a small, fast, seedable pseudo-random number generator (mulberry32).
 * Used instead of faker so the parcels don't depend on faker's shared, global seed
 * state or change when faker is upgraded.
 * @param {number} seed - Starting seed; the same seed always gives the same sequence
 * @returns {() => number} A function returning the next number in [0, 1) on each call,
 * like Math.random
 */
const createRandom = (seed) => () => {
  // `| 0` wraps to 32 bits, which mulberry32 relies on; Math.trunc doesn't wrap
  seed = (seed + 0x6d2b79f5) | 0 // NOSONAR
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296 // sfd-id-check: allow - 2^32, not a CRN
}

/**
 * Checks whether two axis-aligned bounding boxes overlap. Boxes that only touch along an
 * edge or at a corner don't count as overlapping.
 * @param {number[]} a - Box as [minX, minY, maxX, maxY], in BNG metres
 * @param {number[]} b - Box as [minX, minY, maxX, maxY], in BNG metres
 * @returns {boolean} True if the boxes share any area
 */
const overlaps = (a, b) =>
  a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]

const round = (value) => Math.round(value * 100) / 100

/**
 * Generates field-shaped parcel geometries grouped into farms.
 * @param {number} count - Number of geometries to generate
 * @param {number} [seed] - PRNG seed; the same seed always gives the same geometries
 * @returns {Array<{type: 'Polygon', coordinates: number[][][]}>} GeoJSON Polygons, with
 * anticlockwise exterior rings (RFC 7946)
 */
export const generateFarmParcelGeometries = (count, seed = 27700) => {
  const random = createRandom(seed)
  const uniform = (min, max) => min + random() * (max - min)
  const integer = (min, max) => Math.floor(uniform(min, max + 1))

  // Shrink a ring of corners towards its centre, then add wobbling points along each edge
  const fieldRing = (corners, cellSize) => {
    const cx = corners.reduce((sum, [x]) => sum + x, 0) / corners.length
    const cy = corners.reduce((sum, [, y]) => sum + y, 0) / corners.length
    const scale = 1 - (2 * HEDGE_METRES) / cellSize
    const shrunk = corners.map(([x, y]) => [
      cx + (x - cx) * scale,
      cy + (y - cy) * scale
    ])

    const ring = []
    shrunk.forEach(([ax, ay], index) => {
      const [bx, by] = shrunk[(index + 1) % shrunk.length]
      const length = Math.hypot(bx - ax, by - ay)
      const [nx, ny] = [-(by - ay) / length, (bx - ax) / length]
      const segments = integer(MIN_EDGE_SEGMENTS, MAX_EDGE_SEGMENTS)
      ring.push([round(ax), round(ay)])
      for (let s = 1; s < segments; s++) {
        const t = s / segments
        const offset = uniform(-WOBBLE_METRES, WOBBLE_METRES)
        ring.push([
          round(ax + t * (bx - ax) + nx * offset),
          round(ay + t * (by - ay) + ny * offset)
        ])
      }
    })
    ring.push(ring[0])
    return ring
  }

  const farms = []
  const geometries = []
  let failedAttempts = 0

  while (geometries.length < count) {
    const cellSize = uniform(90, 260)
    const cols = integer(3, 8)
    const rows = integer(3, 8)
    const [ax, ay] = ANCHORS[integer(0, ANCHORS.length - 1)]
    const x0 = ax + uniform(-SCATTER_METRES, SCATTER_METRES)
    const y0 = ay + uniform(-SCATTER_METRES, SCATTER_METRES)

    const margin = FARM_GAP_METRES + JITTER * cellSize
    const box = [
      x0 - margin,
      y0 - margin,
      x0 + cols * cellSize + margin,
      y0 + rows * cellSize + margin
    ]
    if (farms.some((other) => overlaps(box, other))) {
      if (++failedAttempts >= MAX_FARM_ATTEMPTS) {
        throw new Error(
          `Can't fit ${count} parcels: no room for another farm after ${geometries.length}`
        )
      }
      continue
    }
    failedAttempts = 0
    farms.push(box)

    // Shared, jittered grid corners: lattice[c][r] is the bottom-left of cell (c, r)
    const lattice = Array.from({ length: cols + 1 }, (_, c) =>
      Array.from({ length: rows + 1 }, (_, r) => [
        x0 + (c + uniform(-JITTER, JITTER)) * cellSize,
        y0 + (r + uniform(-JITTER, JITTER)) * cellSize
      ])
    )

    const used = new Set()
    for (let r = 0; r < rows && geometries.length < count; r++) {
      for (let c = 0; c < cols && geometries.length < count; c++) {
        if (used.has(`${c},${r}`)) continue
        used.add(`${c},${r}`)
        if (random() < EMPTY_CELL_PROBABILITY) continue

        // Anticlockwise corners (RFC 7946 exterior ring winding)
        const double =
          c + 1 < cols &&
          !used.has(`${c + 1},${r}`) &&
          random() < DOUBLE_FIELD_PROBABILITY
        const corners = double
          ? [
              lattice[c][r],
              lattice[c + 1][r],
              lattice[c + 2][r],
              lattice[c + 2][r + 1],
              lattice[c + 1][r + 1],
              lattice[c][r + 1]
            ]
          : [
              lattice[c][r],
              lattice[c + 1][r],
              lattice[c + 1][r + 1],
              lattice[c][r + 1]
            ]
        if (double) used.add(`${c + 1},${r}`)

        geometries.push({
          type: 'Polygon',
          coordinates: [fieldRing(corners, cellSize)]
        })
      }
    }
  }

  return geometries
}

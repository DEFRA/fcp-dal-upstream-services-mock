// British National Grid (EPSG:27700) helpers for the parcel map.

// Extent of the British National Grid that we care about.
export const BNG_EXTENT = [0, 0, 700_000, 1_300_000]

// Grid reference of the square containing (easting, northing), e.g. 10 km -> "SX67",
// 1 km -> "SX6745". Based on the standard OS letter scheme.
export const gridRef = (easting, northing, metres) => {
  const e100 = Math.floor(easting / 100_000)
  const n100 = Math.floor(northing / 100_000)

  let l1 = 19 - n100 - ((19 - n100) % 5) + Math.floor((e100 + 10) / 5)
  let l2 = (((19 - n100) * 5) % 25) + (e100 % 5)
  // The OS grid skips the letter I
  if (l1 > 7) l1++
  if (l2 > 7) l2++
  const letters = String.fromCodePoint(l1 + 65, l2 + 65)

  const digits = Math.round(Math.log10(100_000 / metres))
  if (digits <= 0) return letters
  const within = (value) =>
    String(Math.floor((value % 100_000) / metres)).padStart(digits, '0')
  return `${letters}${within(easting)}${within(northing)}`
}

// The south-west corner and width of the square a grid reference names, e.g.
// "SS7607" -> { easting: 276000, northing: 107000, metres: 1000 }. The reverse of gridRef.
// Returns null if the reference isn't valid.
export const gridSquare = (reference) => {
  const match = /^([A-HJ-Z])([A-HJ-Z])(\d*)$/.exec(reference)
  if (!match || match[3].length % 2 !== 0) return null
  const [, letter1, letter2, digits] = match
  // Letter indexes in the 5 x 5 grid of letters without I
  const index = (letter) => {
    const code = letter.codePointAt(0) - 65
    return code > 7 ? code - 1 : code
  }
  const l1 = index(letter1)
  const l2 = index(letter2)
  const e100 = ((l1 - 2) % 5) * 5 + (l2 % 5)
  const n100 = 19 - Math.floor(l1 / 5) * 5 - Math.floor(l2 / 5)

  const half = digits.length / 2
  const metres = 100_000 / 10 ** half
  const within = (part) => (part ? Number(part) * metres : 0)
  return {
    easting: e100 * 100_000 + within(digits.slice(0, half)),
    northing: n100 * 100_000 + within(digits.slice(half)),
    metres
  }
}

// Upstream matches a group as a sheetId prefix, and groupSize is the group's length. The
// digits of a sheetId are 2 for easting then 2 for northing, so a prefix fixes the easting
// before the northing and most sizes are rectangles, not squares. Width x height in metres:
//   1 S      -> 500 km x 500 km (S is the 500 km square of SA to SZ)
//   2 SS     -> 100 km x 100 km
//   3 SS7    -> 10 km x 100 km (eastings 270-280 km, every northing in SS)
//   4 SS76   -> 1 km x 100 km
//   5 SS760  -> 1 km x 10 km (eastings 276-277 km, northings 100-110 km)
//   6 SS7607 -> 1 km x 1 km (the sheet itself)
// Every group lines up with the national grid, so each can be a map tile.
const GROUP_TILE_SIZES = {
  1: [500_000, 500_000],
  2: [100_000, 100_000],
  3: [10_000, 100_000],
  4: [1_000, 100_000],
  5: [1_000, 10_000],
  6: [1_000, 1_000]
}
export const GROUP_SIZES = [1, 2, 3, 4, 5, 6]
export const DEFAULT_GROUP_SIZE = 6

export const isValidGroupSize = (groupSize) => GROUP_SIZES.includes(groupSize)

// [width, height] of a group's tile, in metres
export const groupTileSize = (groupSize) => GROUP_TILE_SIZES[groupSize]

// The group of the given size containing (easting, northing): the start of its sheetId
export const groupAt = (easting, northing, groupSize) =>
  gridRef(easting, northing, 1000).slice(0, groupSize)

// How parcels are requested, one tile at a time:
//   group - /geometries?bbox=0,0,0,0&group=SS7607, so tiles can only be group squares
//   bbox  - /geometries?bbox=minX,minY,maxX,maxY for a national grid square of any size
export const TILE_MODES = ['group', 'bbox']
export const DEFAULT_TILE_MODE = 'group'

// Square sizes for bbox tiles, in metres. Each divides 100 km, so tiles line up with the
// national grid's 100 km squares.
export const BBOX_TILE_SIZES = [
  100_000, 50_000, 20_000, 10_000, 5_000, 2_000, 1_000, 500
]
export const DEFAULT_BBOX_TILE_SIZE = 10_000

export const isValidBboxTileSize = (metres) => BBOX_TILE_SIZES.includes(metres)

// e.g. 10 km, 500 m
export const formatMetres = (metres) =>
  metres >= 1000 ? `${metres / 1000} km` : `${metres} m`

// e.g. 10 km, or 1 km × 100 km for a rectangle
export const formatTileSize = ([width, height]) =>
  width === height
    ? formatMetres(width)
    : `${formatMetres(width)} × ${formatMetres(height)}`

// A label for the bbox tile whose south-west corner is (minX, minY): its corner's grid
// reference, to the precision the tile size needs, then the size. e.g. SX6040 · 20 km
export const bboxTileLabel = (minX, minY, metres) => {
  let precision = 100_000
  while (metres % precision !== 0) precision /= 10
  return `${gridRef(minX, minY, precision)} · ${formatMetres(metres)}`
}

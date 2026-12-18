import { describe, expect, test } from 'vitest'
import { generateFarmParcelGeometries } from '../../../src/factories/land/farm-parcels.js'
import {
  areaHectares,
  parcelReference,
  pointOnSurface
} from '../../../src/factories/land/grid-reference.js'

const signedArea = (ring) => {
  let sum = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
  }
  return sum / 2
}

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

const extent = (ring) => [
  Math.min(...ring.map(([x]) => x)),
  Math.min(...ring.map(([, y]) => y)),
  Math.max(...ring.map(([x]) => x)),
  Math.max(...ring.map(([, y]) => y))
]

describe('generateFarmParcelGeometries', () => {
  const geometries = generateFarmParcelGeometries(2000)

  test('should generate the requested number of polygons', () => {
    expect(geometries).toHaveLength(2000)
    expect(geometries.every(({ type }) => type === 'Polygon')).toBe(true)
  })

  test('should generate the same geometries for the same seed', () => {
    expect(generateFarmParcelGeometries(50, 1)).toEqual(
      generateFarmParcelGeometries(50, 1)
    )
    expect(generateFarmParcelGeometries(50, 1)).not.toEqual(
      generateFarmParcelGeometries(50, 2)
    )
  })

  test('should produce closed, anticlockwise exterior rings', () => {
    for (const { coordinates } of geometries) {
      const [ring] = coordinates
      expect(ring.at(0)).toEqual(ring.at(-1))
      expect(signedArea(ring)).toBeGreaterThan(0)
    }
  })

  test('should give every parcel a different sheetId and parcelId', () => {
    const references = geometries.map((geometry) => {
      const { sheetId, parcelId } = parcelReference(geometry)
      return `${sheetId} ${parcelId}`
    })
    expect(new Set(references).size).toBe(geometries.length)
  })

  test('should not overlap: no parcel contains a point inside another parcel', () => {
    const rings = geometries.map(({ coordinates }) => coordinates[0])
    const extents = rings.map(extent)
    const points = geometries.map(pointOnSurface)
    points.forEach((point, i) => {
      rings.forEach((ring, j) => {
        const [minX, minY, maxX, maxY] = extents[j]
        const inExtent =
          point[0] >= minX &&
          point[0] <= maxX &&
          point[1] >= minY &&
          point[1] <= maxY
        if (i !== j && inExtent) {
          expect(pointInRing(point, ring)).toBe(false)
        }
      })
    })
  })
})

describe('areaHectares', () => {
  test('should return the area of a polygon in hectares', () => {
    const square = [
      [0, 0],
      [200, 0],
      [200, 200],
      [0, 200],
      [0, 0]
    ]
    expect(areaHectares({ type: 'Polygon', coordinates: [square] })).toBe(4)
  })

  test('should subtract holes and add up MultiPolygon parts', () => {
    const square = (x, size) => [
      [x, 0],
      [x + size, 0],
      [x + size, size],
      [x, size],
      [x, 0]
    ]
    const geometry = {
      type: 'MultiPolygon',
      coordinates: [[square(0, 200), square(50, 100)], [square(1000, 100)]]
    }
    expect(areaHectares(geometry)).toBe(4)
  })
})

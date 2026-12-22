import { describe, expect, test } from 'vitest'
import fs from 'node:fs'
import {
  gridReference,
  parcelReference,
  pointOnSurface
} from '../../../src/factories/land/grid-reference.js'

const square = (x, y, size) => [
  [x, y],
  [x + size, y],
  [x + size, y + size],
  [x, y + size],
  [x, y]
]

describe('gridReference', () => {
  test.each([
    [530000, 180000, 0, 'TQ'],
    [530000, 180000, 1, 'TQ38'],
    [530000, 180000, 2, 'TQ3080'],
    [276944, 107665, 2, 'SS7607'],
    [0, 0, 0, 'SV'],
    [460000, 1210000, 0, 'HP'],
    [699999, 1299999, 0, 'JM']
  ])(
    'should return the reference of (%d, %d) at %d digits as %s',
    (e, n, digits, expected) => {
      expect(gridReference(e, n, digits)).toBe(expected)
    }
  )

  test.each([
    [-1, 100],
    [100, -1],
    [700000, 100],
    [100, 1300000],
    [Number.NaN, 100],
    [100, Number.NaN]
  ])('should return null for a point outside the grid (%d, %d)', (e, n) => {
    expect(gridReference(e, n, 1)).toBeNull()
  })
})

describe('pointOnSurface', () => {
  test('should return the centroid when it lies inside the polygon', () => {
    const geometry = { type: 'Polygon', coordinates: [square(0, 0, 100)] }
    expect(pointOnSurface(geometry)).toEqual([50, 50])
  })

  test('should return a point inside a U-shaped polygon whose centroid lies outside it', () => {
    // A U shape: the centroid falls in the gap between the arms
    const ring = [
      [0, 0],
      [300, 0],
      [300, 300],
      [200, 300],
      [200, 100],
      [100, 100],
      [100, 300],
      [0, 300],
      [0, 0]
    ]
    const [x, y] = pointOnSurface({ type: 'Polygon', coordinates: [ring] })
    const inLeftArm = x > 0 && x < 100 && y > 0 && y < 300
    const inRightArm = x > 200 && x < 300 && y > 0 && y < 300
    const inBase = x > 0 && x < 300 && y > 0 && y < 100
    expect(inLeftArm || inRightArm || inBase).toBe(true)
  })

  test('should avoid a hole that contains the centroid', () => {
    const geometry = {
      type: 'Polygon',
      coordinates: [square(0, 0, 300), square(100, 100, 100)]
    }
    const [x, y] = pointOnSurface(geometry)
    expect(x > 100 && x < 200 && y > 100 && y < 200).toBe(false)
    expect(x > 0 && x < 300 && y > 0 && y < 300).toBe(true)
  })

  test('should use the largest polygon of a MultiPolygon', () => {
    const geometry = {
      type: 'MultiPolygon',
      coordinates: [[square(0, 0, 10)], [square(1000, 1000, 100)]]
    }
    expect(pointOnSurface(geometry)).toEqual([1050, 1050])
  })

  test.each([undefined, null])(
    'should return null for a %s geometry',
    (geometry) => {
      expect(pointOnSurface(geometry)).toBeNull()
    }
  )

  test.each([
    ['a Point', { type: 'Point', coordinates: [100, 100] }],
    [
      'a LineString',
      {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [100, 100]
        ]
      }
    ],
    ['a GeometryCollection', { type: 'GeometryCollection', geometries: [] }],
    ['a Polygon with no coordinates', { type: 'Polygon' }],
    ['a Polygon with no rings', { type: 'Polygon', coordinates: [] }],
    ['a Polygon with an empty ring', { type: 'Polygon', coordinates: [[]] }],
    [
      'a Polygon with Point coordinates',
      { type: 'Polygon', coordinates: [100, 100] }
    ],
    [
      'a Polygon with a malformed hole',
      { type: 'Polygon', coordinates: [square(0, 0, 100), [1, 2]] }
    ],
    [
      'a MultiPolygon with no polygons',
      { type: 'MultiPolygon', coordinates: [] }
    ],
    [
      'a MultiPolygon with an empty polygon',
      { type: 'MultiPolygon', coordinates: [[square(0, 0, 100)], []] }
    ],
    ['a string', 'Polygon']
  ])('should return null for %s', (_, geometry) => {
    expect(pointOnSurface(geometry)).toBeNull()
  })

  test('should fall back to the first vertex for a zero-area polygon', () => {
    const sliver = [
      [100, 100],
      [200, 200],
      [300, 300],
      [100, 100]
    ]
    expect(pointOnSurface({ type: 'Polygon', coordinates: [sliver] })).toEqual([
      100, 100
    ])
  })

  test('should round the point to 8 decimal places', () => {
    const geometry = {
      type: 'Polygon',
      coordinates: [square(0, 0, 1 / 3)]
    }
    expect(pointOnSurface(geometry)).toEqual([0.16666667, 0.16666667])
  })
})

describe('parcelReference', () => {
  test('should give the 1 km sheet and the position within it to 10 m', () => {
    // Point-on-surface is (530150, 180150)
    const geometry = {
      type: 'Polygon',
      coordinates: [square(530100, 180100, 100)]
    }
    expect(parcelReference(geometry)).toEqual({
      sheetId: 'TQ3080',
      parcelId: '1515'
    })
  })

  test('should pad digits with zeros', () => {
    // Point-on-surface is (530005, 180005)
    const geometry = {
      type: 'Polygon',
      coordinates: [square(530000, 180000, 10)]
    }
    expect(parcelReference(geometry)).toEqual({
      sheetId: 'TQ3080',
      parcelId: '0000'
    })
  })

  test('should throw for a parcel outside the grid', () => {
    const geometry = { type: 'Polygon', coordinates: [square(-500, 100, 10)] }
    expect(() => parcelReference(geometry)).toThrow(
      'outside the British National Grid'
    )
  })

  test('should return null for a geometry with no point', () => {
    expect(
      parcelReference({ type: 'Point', coordinates: [100, 100] })
    ).toBeNull()
    expect(parcelReference(undefined)).toBeNull()
  })

  test('should give every synthetic geometry a different reference', () => {
    const geometries = JSON.parse(
      fs.readFileSync(
        new URL('../../../src/factories/valid-geometries.json', import.meta.url)
      )
    )
    const references = geometries.map((geometry) => {
      const { sheetId, parcelId } = parcelReference(geometry)
      return `${sheetId} ${parcelId}`
    })
    expect(new Set(references).size).toBe(geometries.length)
  })
})

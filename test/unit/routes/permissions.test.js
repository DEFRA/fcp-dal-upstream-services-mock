import { describe, expect, test } from 'vitest'
import { parseRequestedFunctions } from '../../../src/routes/kits-v1/permissions.js'

describe('permissions route - parseRequestedFunctions', () => {
  test('splits a pipe-separated function list', () => {
    expect(parseRequestedFunctions('viewLand|amendBusinessDetails')).toEqual([
      'viewLand',
      'amendBusinessDetails'
    ])
  })

  test('handles a single function', () => {
    expect(parseRequestedFunctions('viewLand')).toEqual(['viewLand'])
  })

  test('drops empty tokens from trailing or doubled trailing pipes, like the upstream', () => {
    expect(parseRequestedFunctions('viewLand||')).toEqual(['viewLand'])
  })

  test('keeps leading and middle empty tokens, like the upstream', () => {
    expect(parseRequestedFunctions('|viewLand')).toEqual(['', 'viewLand'])
    expect(parseRequestedFunctions('viewLand||viewCPH')).toEqual([
      'viewLand',
      '',
      'viewCPH'
    ])
  })

  test('returns a single empty token for an empty list, like the upstream', () => {
    expect(parseRequestedFunctions('')).toEqual([''])
  })

  test('returns no tokens when the list is only pipes, like the upstream', () => {
    expect(parseRequestedFunctions('||')).toEqual([])
  })
})

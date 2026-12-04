// Where a dragged column header lands, and the keyboard steps: pure geometry, made-up numbers.
import { describe, expect, it } from 'vitest'
import { EDGE_MAX_SPEED, EDGE_ZONE, dropBefore, edgeScrollSpeed, isNoopDrop, landingPlace, stepTarget, type ColumnBox } from './columnDrag'

const boxes: ColumnBox[] = [
  { key: 'a', left: 0, right: 100 },
  { key: 'b', left: 100, right: 300 },
  { key: 'c', left: 300, right: 400 },
]

describe('dropBefore', () => {
  it('left half of a header goes before it, right half goes before the next', () => {
    expect(dropBefore(boxes, 10)).toBe('a')
    expect(dropBefore(boxes, 60)).toBe('b')
    expect(dropBefore(boxes, 150)).toBe('b')
    expect(dropBefore(boxes, 250)).toBe('c')
  })
  it('past the middle of the last header, or beyond the table, is the end; left of everything is the start', () => {
    expect(dropBefore(boxes, 360)).toBeNull()
    expect(dropBefore(boxes, 900)).toBeNull()
    expect(dropBefore(boxes, -50)).toBe('a')
  })
  it('no headers: the end', () => {
    expect(dropBefore([], 5)).toBeNull()
  })
})

describe('isNoopDrop', () => {
  const keys = ['a', 'b', 'c']
  it('onto itself or just before its follower changes nothing', () => {
    expect(isNoopDrop(keys, 'b', 'b')).toBe(true)
    expect(isNoopDrop(keys, 'b', 'c')).toBe(true)
    expect(isNoopDrop(keys, 'c', null)).toBe(true)
  })
  it('anything else moves it', () => {
    expect(isNoopDrop(keys, 'b', 'a')).toBe(false)
    expect(isNoopDrop(keys, 'b', null)).toBe(false)
    expect(isNoopDrop(keys, 'a', 'c')).toBe(false)
  })
  it('an unknown column is a no-op', () => {
    expect(isNoopDrop(keys, 'zzz', 'a')).toBe(true)
  })
})

describe('stepTarget (keyboard)', () => {
  const keys = ['a', 'b', 'c', 'd']
  it('left goes before the previous column; right goes before the one after the next', () => {
    expect(stepTarget(keys, 'c', -1)).toBe('b')
    expect(stepTarget(keys, 'b', 1)).toBe('d')
  })
  it('one place from the right end goes to the end (null)', () => {
    expect(stepTarget(keys, 'c', 1)).toBeNull()
  })
  it('at an end there is nowhere to go', () => {
    expect(stepTarget(keys, 'a', -1)).toBeUndefined()
    expect(stepTarget(keys, 'd', 1)).toBeUndefined()
    expect(stepTarget(keys, 'nope', 1)).toBeUndefined()
  })
})

describe('landingPlace', () => {
  const keys = ['a', 'b', 'c', 'd']
  it('is the 1-based place after the move', () => {
    expect(landingPlace(keys, 'd', 'a')).toBe(1)
    expect(landingPlace(keys, 'a', null)).toBe(4)
    expect(landingPlace(keys, 'a', 'd')).toBe(3)
    expect(landingPlace(keys, 'c', 'b')).toBe(2)
  })
})

describe('edgeScrollSpeed', () => {
  it('is zero in the middle and for a box with no middle', () => {
    expect(edgeScrollSpeed(300, 0, 600)).toBe(0)
    expect(edgeScrollSpeed(10, 0, EDGE_ZONE * 2 - 1)).toBe(0)
  })
  it('scrolls left near the left edge and right near the right edge, faster at the edge', () => {
    expect(edgeScrollSpeed(0, 0, 600)).toBe(-EDGE_MAX_SPEED)
    expect(edgeScrollSpeed(600, 0, 600)).toBe(EDGE_MAX_SPEED)
    const slow = edgeScrollSpeed(EDGE_ZONE - 5, 0, 600)
    expect(slow).toBeLessThan(0)
    expect(slow).toBeGreaterThan(-EDGE_MAX_SPEED)
    expect(edgeScrollSpeed(600 - EDGE_ZONE + 5, 0, 600)).toBeGreaterThan(0)
  })
})

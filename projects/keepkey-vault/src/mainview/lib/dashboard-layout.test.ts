import { expect, test } from 'bun:test'
import { moveItem, snapSize, stepSize } from './dashboard-layout'

test('moveItem takes a tile out and puts it back at the drop index', () => {
  const list = ['a', 'b', 'c', 'd']
  expect(moveItem(list, 0, 2)).toEqual(['b', 'c', 'a', 'd'])
  expect(moveItem(list, 3, 0)).toEqual(['d', 'a', 'b', 'c'])
  expect(moveItem(list, 1, 3)).toEqual(['a', 'c', 'd', 'b'])
  expect(moveItem(list, 2, 2)).toEqual(list)
  expect(moveItem(list, -1, 2)).toEqual(list)
  expect(moveItem(list, 0, 4)).toEqual(list)
  expect(list).toEqual(['a', 'b', 'c', 'd'])
})

const grid = { colPx: 200, rowPx: 138, gap: 14, columns: 4, max: 4 }

test('snapSize snaps to the nearest whole cell, gaps included', () => {
  expect(snapSize({ w: 1, h: 1 }, 0, 0, grid)).toEqual({ w: 1, h: 1 })
  // Past half a cell (plus gap) the next cell is taken.
  expect(snapSize({ w: 1, h: 1 }, 108, 0, grid)).toEqual({ w: 2, h: 1 })
  expect(snapSize({ w: 1, h: 1 }, 106, 0, grid)).toEqual({ w: 1, h: 1 })
  expect(snapSize({ w: 1, h: 1 }, 214, 152, grid)).toEqual({ w: 2, h: 2 })
  expect(snapSize({ w: 2, h: 2 }, -214, -152, grid)).toEqual({ w: 1, h: 1 })
})

test('snapSize stays within 1..max and within the columns on screen', () => {
  expect(snapSize({ w: 1, h: 1 }, -5000, -5000, grid)).toEqual({ w: 1, h: 1 })
  expect(snapSize({ w: 1, h: 1 }, 5000, 5000, grid)).toEqual({ w: 4, h: 4 })
  expect(snapSize({ w: 1, h: 1 }, 5000, 0, { ...grid, columns: 2 })).toEqual({ w: 2, h: 1 })
})

test('a 4-wide tile shown 2 wide keeps its width when only the height is dragged', () => {
  const narrow = { ...grid, columns: 2 }
  expect(snapSize({ w: 4, h: 1 }, 0, 152, narrow)).toEqual({ w: 4, h: 2 })
  expect(snapSize({ w: 4, h: 1 }, -214, 0, narrow)).toEqual({ w: 1, h: 1 })
})

test('stepSize moves one cell per key and respects the same limits', () => {
  expect(stepSize({ w: 1, h: 1 }, 1, 0, 4, 4)).toEqual({ w: 2, h: 1 })
  expect(stepSize({ w: 1, h: 1 }, -1, -1, 4, 4)).toEqual({ w: 1, h: 1 })
  expect(stepSize({ w: 4, h: 4 }, 1, 1, 4, 4)).toEqual({ w: 4, h: 4 })
  expect(stepSize({ w: 2, h: 1 }, 1, 0, 2, 4)).toEqual({ w: 2, h: 1 })
  expect(stepSize({ w: 4, h: 1 }, 0, 1, 2, 4)).toEqual({ w: 4, h: 2 })
  expect(stepSize({ w: 4, h: 1 }, -1, 0, 2, 4)).toEqual({ w: 1, h: 1 })
})

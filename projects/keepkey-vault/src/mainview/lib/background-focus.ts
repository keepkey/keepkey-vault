/**
 * Where the background art is centred. A screen with one main thing on it (a
 * coin, the balance orbit) marks that element; without one, the art sits in the
 * middle of the window.
 */
import { useLayoutEffect, type RefObject } from 'react'

const marked: HTMLElement[] = []
let point: readonly [number, number] | null = null

/** The centre as fractions of the window, from the top left. */
export function backgroundFocus(): readonly [number, number] {
  return point ? [point[0] / innerWidth, point[1] / innerHeight] : [0.5, 0.5]
}

function place() {
  const element = marked.at(-1), root = document.documentElement.style
  const box = element?.getBoundingClientRect()
  if (!element || !box?.width) {
    point = null
    root.removeProperty('--focus-x'); root.removeProperty('--focus-y')
    return
  }
  // The art stays put while the page scrolls, so measure as if it had not.
  let scrolled = window.scrollY
  for (let up = element.parentElement; up && up !== document.documentElement; up = up.parentElement) scrolled += up.scrollTop
  point = [box.left + box.width / 2, box.top + box.height / 2 + scrolled]
  root.setProperty('--focus-x', `${Math.round(point[0])}px`); root.setProperty('--focus-y', `${Math.round(point[1])}px`)
}

export function useBackgroundFocus(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    marked.push(element)
    place()
    // A sidebar or banner that moves the element resizes one of its ancestors.
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    for (let up: HTMLElement | null = element; up; up = up.parentElement) observer?.observe(up)
    window.addEventListener('resize', place)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      marked.splice(marked.indexOf(element), 1)
      place()
    }
  }, [ref])
}

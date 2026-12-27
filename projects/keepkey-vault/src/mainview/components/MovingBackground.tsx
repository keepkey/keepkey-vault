import { useEffect, useRef, useState } from 'react'
import { useAppearance } from '../lib/appearance'
import { createPainter, type MovingBackground as Kind } from '../lib/background-shaders'

const FRAME_MS = 1000 / 30
/** Where the clock starts: a moment when every shader already looks like itself. */
const START = 40

/** One still frame for the picker. Its WebGL context is released right away: browsers allow only a few. */
export function MovingPreview({ kind }: { kind: Kind }) {
  const { style, mode } = useAppearance()
  const ref = useRef<HTMLSpanElement>(null)
  const [image, setImage] = useState('')
  useEffect(() => {
    const host = ref.current
    if (!host) return
    const canvas = document.createElement('canvas')
    canvas.width = 320; canvas.height = 160
    host.append(canvas) // Attached, so it can read the style's colours.
    const painter = createPainter(canvas, kind, true)
    painter?.draw(START)
    if (painter) setImage(canvas.toDataURL())
    painter?.dispose()
    canvas.remove()
  }, [kind, style, mode])
  return <span ref={ref} className="kk-art kk-art-still" style={image ? { backgroundImage: `url(${image})` } : undefined} aria-hidden="true" />
}

/**
 * Thirty frames a second at most, and none while the window is in the
 * background, while a request waits for a decision, or for people who asked
 * their computer for less motion. They get a still frame.
 */
export function MovingBackground({ kind }: { kind: Kind }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const painter = createPainter(canvas, kind)
    if (!painter) { setFailed(true); return }
    const calm = matchMedia('(prefers-reduced-motion: reduce)')
    let handle = 0, last = 0, clock = START, lost = false
    let pointer: [number, number] | undefined, target: [number, number] | undefined

    const resize = () => {
      // Soft shapes: one pixel per point is enough, even on a dense screen.
      canvas.width = Math.max(1, innerWidth); canvas.height = Math.max(1, innerHeight)
      if (!lost) painter.draw(clock, pointer)
    }
    const frame = (now: number) => {
      handle = requestAnimationFrame(frame)
      if (now - last < FRAME_MS - 2) return
      const step = Math.min(now - last, 100) / 1000
      last = now
      if (document.querySelector('[data-signing-overlay]')) return
      clock += step
      if (target) pointer = pointer ? [pointer[0] + (target[0] - pointer[0]) * 0.12, pointer[1] + (target[1] - pointer[1]) * 0.12] : target
      painter.draw(clock, pointer)
    }
    const run = () => {
      cancelAnimationFrame(handle)
      if (lost) return
      painter.restyle()
      painter.draw(clock, pointer)
      if (!calm.matches && !document.hidden && document.hasFocus()) handle = requestAnimationFrame(frame)
    }
    const move = (event: PointerEvent) => { target = [event.clientX, event.clientY] }
    const lose = () => { lost = true; cancelAnimationFrame(handle); setFailed(true) }
    // A still background follows the focus and the style too.
    const watch = new MutationObserver(() => { if (!lost) { painter.restyle(); painter.draw(clock, pointer) } })
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode', 'data-style', 'style'] })

    resize(); run()
    window.addEventListener('resize', resize)
    window.addEventListener('pointermove', move, { passive: true })
    window.addEventListener('focus', run)
    window.addEventListener('blur', run)
    document.addEventListener('visibilitychange', run)
    calm.addEventListener('change', run)
    canvas.addEventListener('webglcontextlost', lose)
    return () => {
      cancelAnimationFrame(handle)
      watch.disconnect()
      window.removeEventListener('resize', resize)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('focus', run)
      window.removeEventListener('blur', run)
      document.removeEventListener('visibilitychange', run)
      calm.removeEventListener('change', run)
      canvas.removeEventListener('webglcontextlost', lose)
      painter.dispose()
    }
  }, [kind])

  // No WebGL on this computer: a quiet glow in the same colours.
  if (failed) return <div className="kk-art kk-art-glow" aria-hidden="true" />
  return <canvas ref={ref} className="kk-art" data-background-canvas={kind} aria-hidden="true" />
}

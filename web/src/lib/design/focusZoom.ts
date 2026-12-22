/**
 * Focus-zoom choreography. The canvas swaps a tile between its spatial rect and a
 * full-viewport frame in one DOM update; these helpers make that swap read as a zoom.
 *
 *   in:  the full-size tile is revealed by an expanding clip from its old on-canvas rect,
 *        so content is laid out at final size immediately (no stretched text, terminal fits once).
 *   out: classic FLIP — the tile starts at the full viewport and settles into its rect.
 */

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const IN_MS = 260
const OUT_MS = 220

function frameOf(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-tile-frame="${CSS.escape(id)}"]`)
}

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

/** Screen rect of a tile frame, or null when it is not laid out (hidden in focus mode). */
export function measureTile(id: string): DOMRect | null {
  const rect = frameOf(id)?.getBoundingClientRect()
  return rect && rect.width > 1 && rect.height > 1 ? rect : null
}

export function playFocusIn(id: string, from: DOMRect | null): void {
  const el = frameOf(id)
  if (!el || window.matchMedia(REDUCED_MOTION).matches) return
  for (const running of el.getAnimations()) running.cancel()
  const to = el.getBoundingClientRect()
  if (!from) {
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' })
    return
  }
  const top = Math.max(0, from.top - to.top)
  const left = Math.max(0, from.left - to.left)
  const right = Math.max(0, to.right - from.right)
  const bottom = Math.max(0, to.bottom - from.bottom)
  el.animate(
    [
      { clipPath: `inset(${top}px ${right}px ${bottom}px ${left}px round 10px)` },
      { clipPath: 'inset(0px 0px 0px 0px round 0px)' },
    ],
    { duration: IN_MS, easing: EASE },
  )
}

export function playFocusOut(id: string, from: DOMRect | null): void {
  const el = frameOf(id)
  if (!el || !from || window.matchMedia(REDUCED_MOTION).matches) return
  for (const running of el.getAnimations()) running.cancel()
  const to = el.getBoundingClientRect()
  if (to.width < 1 || to.height < 1) return
  const sx = from.width / to.width
  const sy = from.height / to.height
  const dx = from.left - to.left
  const dy = from.top - to.top
  const lift = el.style.zIndex
  el.style.zIndex = '999'
  const animation = el.animate(
    [
      { transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
      { transformOrigin: '0 0', transform: 'none' },
    ],
    { duration: OUT_MS, easing: EASE },
  )
  const restore = (): void => {
    el.style.zIndex = lift
  }
  animation.onfinish = restore
  animation.oncancel = restore
}

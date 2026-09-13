type Size = Readonly<{ width: number; height: number }>
/** Every viewer maps its letterboxed display back to the one page's pixel coordinates. */
export function framePoint(viewport: Size, frame: Size, x: number, y: number): { x: number; y: number; scale: number } | undefined {
  if (![viewport.width, viewport.height, frame.width, frame.height].every(value => Number.isFinite(value) && value > 0)) return undefined
  const scale = Math.min(viewport.width / frame.width, viewport.height / frame.height)
  x = (x - (viewport.width - frame.width * scale) / 2) / scale
  y = (y - (viewport.height - frame.height * scale) / 2) / scale
  return x >= 0 && y >= 0 && x < frame.width && y < frame.height ? { x, y, scale } : undefined
}

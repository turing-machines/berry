// A fullscreen view borrows the terminal's default background, including the
// emulator's padding outside the cell grid. Release it when the view closes.
export function isTerminalBackground(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
}

export class TerminalBackground {
  #color: string | undefined

  select(color?: string): string {
    if (color === this.#color) return ''
    if (color !== undefined && !isTerminalBackground(color)) throw new Error('Expected a six-digit RGB terminal background')
    this.#color = color
    return color === undefined ? '\x1b]111\x07' : '\x1b]11;' + color + '\x07'
  }
}

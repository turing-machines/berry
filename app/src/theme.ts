import { Platform } from 'react-native'

/** The machine is light. Not "light unless your OS says otherwise" — light. */
export const C = {
  bg: '#ffffff',
  surface: '#f5f6f8',
  border: '#e4e7ec',
  text: '#12161c',
  dim: '#68737f',
  accent: '#2f6fd0',
  onAccent: '#ffffff',
  code: '#0e7490',
  userBg: '#eaf1fd',
  userBorder: '#cfe0f8',
  live: '#2f9e75',
  down: '#c4544a',
}

export type Palette = typeof C

/**
 * The one status dress every screen display wears — the chip in the feed,
 * the panel bar, the header taskbar. A LIVE line wears the green dot; an
 * ended one is dotless, its container softly faded (the name keeps full
 * ink — a chip too faint to FIND fails as a handle). Never a second rule:
 * three displays with three readings of "done" is how the header came to
 * show a green dot on finished lines.
 */
export const lineStatus = (done: boolean) =>
  done
    ? { dot: null as string | null, label: 'done' }
    : { dot: C.live as string | null, label: 'running…' }

/** The soft fade an ended line's chip wears — dim enough to read as past, bright enough to find. */
export const FADE = 0.8

/**
 * The one reading measure: every column of content — the chat, the tape
 * list — centers at this width. Full-bleed is for maps and drawings, not
 * for lines of text with their labels at the far edge of a wide screen.
 */
export const COLUMN = 820

export const mono = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' })

// Semantic appearance values. Native styles and authored DOM appearance
// derive their representations from these values without owning another palette.
export const light = Object.freeze({
  accent: '#1763d8', onAccent: '#ffffff', accentSoft: '#e8f0fe',
  ink: '#1c1f26', secondary: '#5b6270', muted: '#666d79', faint: '#666d79',
  surface: '#ffffff', panel: '#f7f8fa', ground: '#f2f4f7', fill: '#eef1f5', border: '#e3e7ee',
  added: '#216b45', addedSoft: '#eaf5ed', removed: '#a13a2c', removedSoft: '#fbeae7',
  danger: '#b33e30', notice: '#fbeae7', noticeInk: '#a13a2c', shadow: 'rgba(169,177,191,0.33)',
  bubbleIn: '#ffffff', bubbleInInk: '#1c1f26', bubbleOut: '#1d6ef2', bubbleOutInk: '#ffffff',
})
export type Colors = Readonly<{ [K in keyof typeof light]: string }>
export const dark: Colors = Object.freeze({
  accent: '#ef9bb5', onAccent: '#1c191b', accentSoft: '#44303a',
  ink: '#eee8ec', secondary: '#b1a5ad', muted: '#a0959d', faint: '#a0959d',
  surface: '#292428', panel: '#241f23', ground: '#1c191b', fill: '#302a2e', border: '#50464e',
  added: '#8ad4a5', addedSoft: '#1d3529', removed: '#ffa294', removedSoft: '#39201b',
  danger: '#eb6d5b', notice: '#39201b', noticeInk: '#ffa294', shadow: 'rgba(0,0,0,0.34)',
  bubbleIn: '#2b272c', bubbleInInk: '#eee8ec', bubbleOut: '#2b5278', bubbleOutInk: '#ffffff',
})
export type ThemeMode = 'system' | 'light' | 'dark'
// A text line stays within a readable measure; diagrams, tables and code may use
// the whole conversation width, so an answer is as wide as what it shows.
export const metrics = Object.freeze({contentWidth: 760, textSize: 15, textLine: 23, textMeasure: 560,
  space: Object.freeze({small: 6, regular: 12, section: 20}), radius: Object.freeze({control: 12, card: 18}), codeSize: 13})

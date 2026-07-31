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

export const mono = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' })

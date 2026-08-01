import Constants from 'expo-constants'

/** The port: where this machine's tape is exposed. A leaf module — anything may import it. */
export function endpoint(): string {
  const override = process.env.EXPO_PUBLIC_BERRY_URL
  if (override) return override

  // On web, the page is already served from the machine's host.
  const location = (globalThis as any).location
  if (location?.hostname) return `ws://${location.hostname}:7777`

  const hostUri =
    (Constants.expoConfig as any)?.hostUri ?? (Constants as any).expoGoConfig?.debuggerHost ?? ''
  const host = String(hostUri).split(':')[0] || 'localhost'
  return `ws://${host}:7777`
}

export const http = () => endpoint().replace(/^ws/, 'http')

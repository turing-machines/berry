import { useEffect, useState } from 'react'
import { ActivityIndicator, Image, Text, View } from 'react-native'
import type { Startup as StartupState } from '../platform/contracts.ts'
import { useTheme } from '../theme.tsx'
import { Button } from './button.tsx'
import icon from '../../assets/icon.png'

export const startupPhases: Readonly<Record<string, string>> = {
  'reset-history': 'Checking saved history',
  'reset-settings': 'Keeping your settings and connections',
  'reset-processes': 'Stopping running processes',
  'reset-erasing': 'Clearing machine history and files',
  'reset-restoring': 'Restoring your settings',
  connecting: 'Connecting',
  launching: 'Getting ready',
  components: 'Preparing your tools',
  assembly: 'Preparing your agents',
  history: 'Opening your saved history',
  restoring: 'Restoring your agents',
  services: 'Starting your services',
}

export function Startup({ state, error, retry, remote }: {
  state?: StartupState | undefined; error?: string | undefined; retry(): void; remote(): void
}) {
  const { color } = useTheme()
  const [now, setNow] = useState(Date.now)
  const [details, setDetails] = useState(false)
  useEffect(() => {
    if (error) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [error])
  useEffect(() => setDetails(false), [error])
  const elapsed = Math.max(0, Math.floor((now - (state?.startedAt ?? now)) / 1000))
  const label = state?.status === 'Running' ? 'Opening Home' : startupPhases[state?.phase ?? 'connecting'] ?? 'Getting ready'
  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
    <View style={{ width: '100%', maxWidth: 420, alignItems: 'center', gap: 24 }}>
      <Image source={icon} accessibilityLabel="Berry" style={{ width: 88, height: 88, borderRadius: 22 }} />
      <View style={{ gap: 10, alignItems: 'center' }}>
        <Text accessibilityRole="header" style={{ color: color.ink, fontSize: 28, fontWeight: '600', textAlign: 'center', letterSpacing: -0.6 }}>
          {error ? 'Berry couldn’t open' : 'Opening Berry'}
        </Text>
        <Text style={{ color: color.secondary, fontSize: 15, lineHeight: 22, textAlign: 'center' }}>
          {error ? 'Try again in a moment.' : 'Getting things ready, right where you left them.'}
        </Text>
      </View>
      {error ? <View style={{ width: '100%', gap: 10 }}>
        <Button label="Try again" primary onPress={retry} />
        <Button label={details ? 'Hide details' : 'Show details'} onPress={() => setDetails(!details)} />
        {details && <>
          <Text selectable accessibilityRole="alert" style={{ color: color.secondary, fontSize: 13, lineHeight: 20, padding: 16, backgroundColor: color.surface, borderRadius: 12 }}>{error}</Text>
          <Button label="Connection settings" onPress={remote} />
        </>}
      </View> : <View style={{ alignItems: 'center', gap: 14, minHeight: 88 }}>
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
          <ActivityIndicator size="small" color={color.accent} />
          <Text accessibilityLiveRegion="polite" style={{ color: color.secondary, fontSize: 14 }}>{label}</Text>
        </View>
        {elapsed >= 10 && <Text style={{ color: color.muted, fontSize: 12, textAlign: 'center', lineHeight: 19 }}>
          {`Still working · ${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}\nLarger histories can take a little longer to open.`}
        </Text>}
      </View>}
    </View>
  </View>
}

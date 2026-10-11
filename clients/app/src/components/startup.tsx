import { useEffect, useState } from 'react'
import { ActivityIndicator, Image, Text, View } from 'react-native'
import { useTheme } from '../ui/theme.tsx'
import { Button } from '../ui/button.tsx'
import icon from '../../assets/icon.png'

export function Loading() {
  const { color } = useTheme()
  return <View style={{flex: 1, alignItems: 'center', justifyContent: 'center', gap: 24, backgroundColor: color.ground}}>
    <Image source={icon} accessibilityLabel="Berry" style={{width: 88, height: 88, borderRadius: 22}} />
    <ActivityIndicator accessibilityLabel="Loading" size="small" color={color.accent} />
  </View>
}

export function Startup({ error, retry, remote }: {
  error?: string | undefined; retry(): void; remote(): void
}) {
  const { color } = useTheme()
  const [details, setDetails] = useState(false)
  useEffect(() => setDetails(false), [error])
  if (!error) return <Loading />
  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
    <View style={{ width: '100%', maxWidth: 420, alignItems: 'center', gap: 24 }}>
      <Image source={icon} accessibilityLabel="Berry" style={{ width: 88, height: 88, borderRadius: 22 }} />
      <View style={{ gap: 10, alignItems: 'center' }}>
        <Text accessibilityRole="header" style={{ color: color.ink, fontSize: 28, fontWeight: '600', textAlign: 'center', letterSpacing: -0.6 }}>
          Berry couldn’t open
        </Text>
        <Text style={{ color: color.secondary, fontSize: 15, lineHeight: 22, textAlign: 'center' }}>
          Try again in a moment.
        </Text>
      </View>
      <View style={{ width: '100%', gap: 10 }}>
        <Button label="Try again" primary onPress={retry} />
        <Button label={details ? 'Hide details' : 'Show details'} onPress={() => setDetails(!details)} />
        {details && <>
          <Text selectable accessibilityRole="alert" style={{ color: color.secondary, fontSize: 13, lineHeight: 20, padding: 16, backgroundColor: color.surface, borderRadius: 12 }}>{error}</Text>
          <Button label="Connection settings" onPress={remote} />
        </>}
      </View>
    </View>
  </View>
}

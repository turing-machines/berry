import { useEffect, useState } from 'react'
import {ActivityIndicator, Image, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import { useStyle } from '../ui/style.tsx'
import { Button } from '../ui/button.tsx'
import icon from '../../assets/icon.png'
import {CollectionPage, Details} from '../ui/collection.tsx'

/** A machine's readiness occupies its work area, never the application shell. */
export function ConnectionProgress({place, error, phase, retry, remote}: {place: string; error?: string | undefined; phase?: string | undefined; retry(): void; remote(): void}) {
  const {color, scaled} = useStyle()
  const progress = <View testID="machine-connection" style={{paddingVertical: scaled(24), gap: scaled(14), alignItems: place === 'agents' || place === 'resources' ? 'flex-start' : 'center'}}>
    {!error ? <MachineProgress phase={phase} /> : <Text style={{color: color.secondary}}>Your workspace is temporarily unavailable. Your account and settings are still here.</Text>}
    {!!error && <><Button label="Reconnect workspace" onPress={retry} />
      <Details><Text selectable style={{color: color.secondary}}>{error}</Text><Button label="Connection settings" onPress={remote} /></Details></>}
  </View>
  // Home is its agent, never a page of its own: it waits where the agent will open.
  return place === 'agents' || place === 'resources' ? <CollectionPage title={place === 'agents' ? 'Agents' : 'History'} description="Your workspace">{progress}</CollectionPage>
    : <View style={{flex: 1, alignItems: 'center', justifyContent: 'center', padding: scaled(24)}}>{progress}</View>
}

export function MachineProgress({phase}: {phase?: string | undefined}) {
  const {color, scaled} = useStyle()
  const label = phase === 'stopping' ? 'Saving your work…'
    : phase === 'components' || phase === 'assembly' ? 'Applying your changes…'
    : phase === 'history' || phase === 'restoring' ? 'Restoring your conversations…'
    : 'Opening Berry…'
  return <View testID="machine-progress" accessibilityRole="progressbar" style={{flexDirection: 'row', alignItems: 'center', gap: scaled(10), paddingVertical: scaled(8)}}>
    <ActivityIndicator size="small" color={color.accent} /><Text accessibilityLiveRegion="polite" style={{color: color.secondary}}>{label}</Text>
  </View>
}

export function Loading({label}: {label?: string} = {}) {
  const { color, scaled, radius, font } = useStyle()
  return <View style={{flex: 1, alignItems: 'center', justifyContent: 'center', gap: scaled(24), backgroundColor: color.ground}}>
    <Image source={icon} accessibilityLabel="Berry" style={{width: scaled(88), height: scaled(88), borderRadius: radius(22)}} />
    {!!label && <Text accessibilityLiveRegion="polite" style={{color: color.ink, fontSize: scaled(18), fontWeight: font.weight.medium, textAlign: 'center'}}>{label}</Text>}
    <ActivityIndicator accessibilityLabel={label ?? 'Loading'} size="small" color={color.accent} />
  </View>
}

export function Startup({ error, retry, remote }: {
  error?: string | undefined; retry(): void; remote(): void
}) {
  const { color, scaled, radius, font } = useStyle()
  const [details, setDetails] = useState(false)
  useEffect(() => setDetails(false), [error])
  if (!error) return <Loading />
  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: scaled(32) }}>
    <View style={{ width: '100%', maxWidth: scaled(420), alignItems: 'center', gap: scaled(24) }}>
      <Image source={icon} accessibilityLabel="Berry" style={{ width: scaled(88), height: scaled(88), borderRadius: radius(22) }} />
      <View style={{ gap: scaled(10), alignItems: 'center' }}>
        <Text accessibilityRole="header" style={{ color: color.ink, fontSize: scaled(28), fontWeight: font.weight.semibold, textAlign: 'center', letterSpacing: scaled(-0.6) }}>
          Berry couldn’t open
        </Text>
        <Text style={{ color: color.secondary, fontSize: scaled(15), lineHeight: scaled(22), textAlign: 'center' }}>
          Try again in a moment.
        </Text>
      </View>
      <View style={{ width: '100%', gap: scaled(10) }}>
        <Button label="Try again" primary onPress={retry} />
        <Button label={details ? 'Hide details' : 'Show details'} onPress={() => setDetails(!details)} />
        {details && <>
          <Text selectable accessibilityRole="alert" style={{ color: color.secondary, fontSize: scaled(13), lineHeight: scaled(20), padding: scaled(16), backgroundColor: color.surface, borderRadius: radius(12) }}>{error}</Text>
          <Button label="Connection settings" onPress={remote} />
        </>}
      </View>
    </View>
  </View>
}

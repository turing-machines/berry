import {Text, View} from 'react-native'
import type {AudioState} from '../../../shared/audio.ts'
import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'

export function AudioPanel({state, mute, close}: {state: AudioState; mute(muted: boolean): void; close(): void}) {
  const {color} = useTheme()
  return <View testID="audio-panel" style={{padding: 12, gap: 8, backgroundColor: color.surface}}>
    <Text accessibilityLiveRegion="polite" style={{color: color.ink}}>{state.message}</Text>
    {state.phase === 'connected' && <Text style={{color: color.secondary}}>{state.muted ? 'Microphone muted.' : 'Microphone on.'}</Text>}
    {state.phase === 'ended' && <Text style={{color: color.secondary}}>{state.remote === 'completed' ? 'Remote audio completion observed.'
      : state.remote === 'admitted' ? 'Microphone released. End request accepted; remote completion has not been observed.'
      : state.remote === 'pending' ? 'Microphone released. Sending end request…'
      : state.remote === 'unconfirmed' ? 'Microphone released. Remote completion is unconfirmed.' : 'Local audio is closed.'}</Text>}
    <View style={{flexDirection: 'row', gap: 8}}>
      {state.phase === 'connected' && <Button label={state.muted ? 'Unmute microphone' : 'Mute microphone'} onPress={() => mute(!state.muted)} />}
      {state.phase !== 'ended' && <Button label="End audio" onPress={close} />}
    </View>
  </View>
}

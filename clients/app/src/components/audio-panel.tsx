import {useEffect, useRef, useState} from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {AudioState, AudioSource} from '../../../shared/audio.ts'
import type {Api} from '../../../shared/api.ts'
import {AudioUse, audioSupported} from '../platform/audio'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'

// One view owns its explicit local media use, independently of a transcript.
// Disposal releases that use; it never guesses that remote completion occurred.
export function useAudioConnection(api: Api, owner: string | undefined) {
  const current = useRef<AudioUse | undefined>(undefined)
  const [state, setState] = useState<AudioState>()
  useEffect(() => {
    setState(undefined)
    return () => {const use = current.current; current.current = undefined; void use?.close()}
  }, [api, owner])
  return {state, available: audioSupported(), connect: (source: AudioSource) => {
    if (!audioSupported() || current.current && current.current.state.phase !== 'ended') return
    const use = new AudioUse(api, source, next => {if (current.current === use) setState(next)})
    current.current = use
    setState(use.state)
    void use.start()
  }, mute: (muted: boolean) => current.current?.mute(muted), close: () => {void current.current?.close()}}
}

export function AudioInvitation({audio, source}: {audio: ReturnType<typeof useAudioConnection>; source: AudioSource}) {
  const {color, scaled} = useStyle()
  return <View style={{padding: scaled(12), gap: scaled(8)}}>
    <Text style={{color: color.ink}}>Audio invitation</Text>
    <Text style={{color: color.secondary}}>{audio.available ? 'Connect your microphone and speakers while this session is available.' : 'Audio capture is unavailable on this client.'}</Text>
    <Button label="Connect audio" disabled={!audio.available || !!audio.state && audio.state.phase !== 'ended'} onPress={() => audio.connect(source)} />
  </View>
}

export function AudioPanel({state, mute, close}: {state: AudioState; mute(muted: boolean): void; close(): void}) {
  const {color, scaled} = useStyle()
  return <View testID="audio-panel" style={{padding: scaled(12), gap: scaled(8), backgroundColor: color.surface}}>
    <Text accessibilityLiveRegion="polite" style={{color: color.ink}}>{state.message}</Text>
    {state.phase === 'connected' && <Text style={{color: color.secondary}}>{state.muted ? 'Microphone muted.' : 'Microphone on.'}</Text>}
    {state.phase === 'ended' && <Text style={{color: color.secondary}}>{state.remote === 'completed' ? 'Remote audio completion observed.'
      : state.remote === 'admitted' ? 'Microphone released. End request accepted; remote completion has not been observed.'
      : state.remote === 'pending' ? 'Microphone released. Sending end request…'
      : state.remote === 'unconfirmed' ? 'Microphone released. Remote completion is unconfirmed.' : 'Local audio is closed.'}</Text>}
    <View style={{flexDirection: 'row', gap: scaled(8)}}>
      {state.phase === 'connected' && <Button label={state.muted ? 'Unmute microphone' : 'Mute microphone'} onPress={() => mute(!state.muted)} />}
      {state.phase !== 'ended' && <Button label="End audio" onPress={close} />}
    </View>
  </View>
}

import {useEffect, useState} from 'react'
import {Text, View} from 'react-native'
import type {Api} from '../../../shared/api.ts'
import {readTranscript, readTranscriptChunk, type Transcript, type TranscriptEntry} from '../../../../machine/ports/transcript.ts'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'

// One bounded page of inert imported observations. Native text never enters
// Message, Surface, input, permission or navigation interpreters.
export function ConversationTranscript({api, reference}: {api: Api; reference: string}) {
  const {color} = useTheme(), [manifest, setManifest] = useState<Transcript>(), [entries, setEntries] = useState<readonly TranscriptEntry[]>([])
  const [chunk, setChunk] = useState(0), [offset, setOffset] = useState(0), [error, setError] = useState(''), [loading, setLoading] = useState(true)
  useEffect(() => {
    const lifetime = new AbortController()
    setLoading(true); setError('')
    void (async () => {
      const value = readTranscript(await api.value(reference, lifetime.signal))
      const page = value.chunks[chunk] ? readTranscriptChunk(await api.value(value.chunks[chunk]!.$ref, lifetime.signal)) : []
      lifetime.signal.throwIfAborted(); setManifest(value); setEntries(page); setLoading(false)
    })().catch(error => {if (!lifetime.signal.aborted) {setError(error instanceof Error ? error.message : 'Earlier conversation is unavailable'); setLoading(false)}})
    return () => lifetime.abort()
  }, [api, reference, chunk])
  const page = entries.slice(offset, offset + 40)
  return <View testID="conversation-transcript" style={{gap: 10, width: '100%', paddingVertical: 8}}>
    <Text style={{fontWeight: '600', color: color.secondary}}>Earlier conversation</Text>
    <Text style={{fontSize: 12, color: color.muted}}>Imported history · {manifest?.coverage ?? 'loading'}{manifest?.reason ? ' · ' + manifest.reason : ''}</Text>
    {!!error && <Text accessibilityRole="alert" style={{color: color.noticeInk}}>{error}</Text>}
    {loading ? <Text style={{color: color.secondary}}>Loading earlier messages…</Text> : page.map(entry => <View key={entry.ordinal} style={{gap: 3, alignItems: entry.role === 'user' ? 'flex-end' : 'flex-start'}}>
      <Text style={{fontSize: 11, color: color.muted}}>{entry.role === 'user' ? 'You' : entry.role === 'assistant' ? 'Agent' : 'Native activity'}{entry.at ? ' · ' + entry.at : ''}</Text>
      <Text selectable style={{fontSize: 14, lineHeight: 21, color: color.ink}}>{entry.text}</Text>
    </View>)}
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
      {(chunk > 0 || offset > 0) && <Button label="Previous history" disabled={loading} onPress={() => {if (offset) setOffset(Math.max(0, offset - 40)); else {setChunk(chunk - 1); setOffset(0)}}} />}
      {(offset + 40 < entries.length || chunk + 1 < (manifest?.chunks.length ?? 0)) && <Button label="More history" disabled={loading} onPress={() => {if (offset + 40 < entries.length) setOffset(offset + 40); else {setChunk(chunk + 1); setOffset(0)}}} />}
    </View>
  </View>
}

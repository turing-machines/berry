import {useState} from 'react'
import {Text, TextInput, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {Api} from '../../../shared/api.ts'
import type {ComponentSnapshot} from '../../../../machine/components.ts'
import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'
import {ConfigurationForm} from './configuration-form.tsx'

export function ComponentCredentials({api, entries, connected}: {api: Api; entries: NonNullable<ComponentSnapshot['credentials']>; connected: boolean}) {
  const {color} = useTheme(), [name, setName] = useState(''), [value, setValue] = useState(''), [hint, setHint] = useState('')
  const [uses, setUses] = useState<readonly string[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [editing, setEditing] = useState(false), [removing, setRemoving] = useState<string>()
  const style = {color: color.ink, backgroundColor: color.panel, borderColor: color.border, borderWidth: 1, borderRadius: 10, padding: 12}
  const send = async (action: 'credential.set' | 'credential.remove', selected: string) => {
    setBusy(true); setError('')
    try {
      await api.resource('components', AbortSignal.timeout(30000), action === 'credential.remove'
        ? {action, name: selected} : {action, name: selected, value, uses, hint})
      setValue(''); setEditing(false); setRemoving(undefined)
    } catch {setValue(''); setError('Credential change could not be confirmed. Check custody availability before submitting another value.')}
    finally {setBusy(false)}
  }
  return <View style={{gap: 18}}>
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: 24, fontWeight: '600'}}>API keys & credentials</Text>
    <Text style={{color: color.secondary, lineHeight: 21}}>Save a key here, then use its name in your component settings. Key values stay private and are never included in agent history.</Text>
    {entries.map(entry => <View key={entry.name} style={{gap: 10, padding: 18, borderColor: color.border, borderWidth: 1, borderRadius: 14, backgroundColor: color.surface}}>
      <View style={{flexDirection: 'row', gap: 10, alignItems: 'center'}}><Ionicons name="key-outline" size={20} color={color.accent} /><Text style={{color: color.ink, fontWeight: '600', flexShrink: 1}}>{entry.name}</Text></View>
      {!!entry.hint && <Text style={{color: color.secondary}}>{entry.hint}</Text>}
      <Text style={{color: color.secondary, fontSize: 12}}>Allowed destinations: {entry.uses.join(', ')}</Text>
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 6}}>
        <Button label={`Replace credential ${entry.name}`} icon="create-outline" disabled={busy || !connected} onPress={() => {setEditing(true); setName(entry.name); setHint(entry.hint); setUses(entry.uses); setValue('')}} />
        <Button label={`Remove credential ${entry.name}`} icon="trash-outline" disabled={busy || !connected} onPress={() => setRemoving(entry.name)} />
      </View>
      {removing === entry.name && <View style={{gap: 8}}><Text style={{color: color.danger}}>Connections using this key may stop working. Remove it?</Text>
        <View style={{flexDirection: 'row', gap: 8}}><Button label="Confirm credential removal" disabled={busy || !connected} onPress={() => {void send('credential.remove', entry.name)}} /><Button label="Keep credential" disabled={busy} onPress={() => setRemoving(undefined)} /></View>
      </View>}
    </View>)}
    {!editing ? <View style={{alignItems: 'flex-start'}}><Button label="Add credential" icon="add-outline" primary disabled={!connected} onPress={() => {setEditing(true); setName(''); setValue(''); setHint(''); setUses([])}} /></View>
      : <View style={{gap: 12, padding: 20, borderColor: color.border, borderWidth: 1, borderRadius: 16, backgroundColor: color.surface}}>
    <Text style={{color: color.ink, fontSize: 16, fontWeight: '600'}}>{entries.some(entry => entry.name === name) ? 'Replace a saved key' : 'Add a credential'}</Text>
    <Text style={{color: color.secondary}}>Name</Text>
    <TextInput accessibilityLabel="Credential name" placeholder="A name to use in settings" placeholderTextColor={color.muted} value={name} onChangeText={setName} editable={!busy && connected} style={style} />
    <Text style={{color: color.secondary}}>Key value</Text>
    <TextInput accessibilityLabel="Credential value" placeholder="Paste your key" placeholderTextColor={color.muted} secureTextEntry autoCapitalize="none" autoCorrect={false} value={value} onChangeText={setValue} editable={!busy && connected} style={style} />
    <Text style={{color: color.secondary}}>Description · Optional</Text>
    <TextInput accessibilityLabel="Credential description" placeholder="What is this key for?" placeholderTextColor={color.muted} value={hint} onChangeText={setHint} editable={!busy && connected} style={style} />
    <Text style={{color: color.secondary}}>Allowed destinations</Text>
    <ConfigurationForm schema={{type: 'array', minItems: 1, maxItems: 32, items: {type: 'string'}, description: 'Exact destinations permitted to use this credential.'}}
      label="Credential destinations" value={uses} onChange={next => setUses(next as string[])} disabled={busy || !connected} />
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}><Button label={entries.some(entry => entry.name === name) ? 'Replace stored credential' : 'Store credential'} primary disabled={busy || !connected || !name || !value || !uses.length}
      onPress={() => {void send('credential.set', name)}} />
      <Button label="Cancel credential changes" disabled={busy} onPress={() => {setEditing(false); setValue(''); setError('')}} /></View>
    </View>}
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
  </View>
}

import {useState} from 'react'
import {ActivityIndicator, Text, TextInput, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {Api} from '../../../shared/api.ts'
import type {SecretsSnapshot, SecretObservation, SecretStoreObservation} from '../../../../machine/secrets.ts'
import {validSecretName} from '../../../../machine/secret-names.ts'
import {useResource} from '../resource.ts'
import {readSecrets} from '../../../../server/observations.ts'

import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'
import {ConfigurationForm} from './configuration-form.tsx'

export function SecretSettings({api}: {api: Api}) {
  const snapshot = useResource(api, 'secrets', true, readSecrets)
  const {color} = useTheme(), [editing, setEditing] = useState<SecretObservation | 'new'>(), [removing, setRemoving] = useState<SecretObservation>()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const data = snapshot.value, entries = data?.entries ?? [], connected = snapshot.connected
  return <View style={{gap: 18}}>
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: 24, fontWeight: '600'}}>Secrets</Text>
    <Text style={{color: color.secondary, lineHeight: 21}}>Saved keys for this machine. Components use a reference; values stay in the selected vault.</Text>
    {!connected && <View style={{flexDirection: 'row', alignItems: 'center', gap: 10}}><ActivityIndicator size="small" color={color.muted} />
      <Text style={{color: color.secondary}}>{data ? 'Reconnecting… Showing the last observed secrets.' : 'Loading secrets…'}</Text></View>}
    {data?.imports.map(item => <Text key={item.name} style={{color: color.noticeInk}}>{item.name}: {item.reason}</Text>)}
    {data?.stores.filter(store => !store.available).map(store => <Text key={store.id} style={{color: color.danger}}>{store.name}: {store.reason}</Text>)}
    {connected && !data?.stores.length && <Text style={{color: color.secondary}}>Install or enable a secret storage component in Components to save keys.</Text>}
    {connected && !entries.length && !editing && <View style={{padding: 24, gap: 8, borderRadius: 14, backgroundColor: color.surface}}>
      <Ionicons name="key-outline" size={28} color={color.muted} /><Text style={{color: color.ink, fontWeight: '600'}}>No secrets saved yet</Text>
      <Text style={{color: color.secondary}}>Add a credential when a component or connection needs one.</Text>
    </View>}
    {entries.map(entry => {
      const store = data?.stores.find(store => store.id === entry.store && store.identity === entry.identity)
      return <View key={entry.id} style={{gap: 10, padding: 18, borderColor: color.border, borderWidth: 1, borderRadius: 14, backgroundColor: color.surface}}>
        <View style={{flexDirection: 'row', gap: 10, alignItems: 'center'}}><Ionicons name="key-outline" size={20} color={color.accent} /><Text style={{color: color.ink, fontWeight: '600', flexShrink: 1}}>{entry.name}</Text></View>
        <Text style={{color: color.secondary}}>{store?.name ?? entry.store}{entry.available ? '' : ' · Unavailable'}</Text>
        {!!entry.hint && <Text style={{color: color.secondary}}>{entry.hint}</Text>}
        <Text style={{color: color.secondary, fontSize: 12}}>Allowed destinations: {entry.uses.join(', ') || 'Unavailable'}</Text>
        {store?.writable && <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 6}}>
          <Button label={`Replace credential ${entry.name}`} icon="create-outline" disabled={busy || !connected || !entry.available} onPress={() => {setEditing(entry); setRemoving(undefined); setError('')}} />
          <Button label={`Remove credential ${entry.name}`} icon="trash-outline" disabled={busy || !connected || !entry.available} onPress={() => {setRemoving(entry); setEditing(undefined); setError('')}} />
        </View>}
        {removing?.id === entry.id && <View style={{gap: 8}}><Text style={{color: color.danger}}>Connections using this key may stop working. Remove it?</Text>
          {removing.revision !== entry.revision && <Text style={{color: color.danger}}>The store changed. Cancel and inspect the saved key before removing it.</Text>}
          <View style={{flexDirection: 'row', gap: 8}}><Button label="Confirm credential removal" disabled={busy || !connected || removing.revision !== entry.revision} onPress={() => {
            setBusy(true); setError(''); void api.resource('secrets', AbortSignal.timeout(30000), {action: 'remove', id: removing.id, revision: removing.revision})
              .then(() => setRemoving(undefined)).catch(() => setError('Removal could not be confirmed. Inspect the current store before trying again.')).finally(() => setBusy(false))
          }} /><Button label="Keep credential" disabled={busy} onPress={() => setRemoving(undefined)} /></View>
        </View>}
      </View>
    })}
    {editing && data ? <SecretEditor key={editing === 'new' ? 'new' : editing.id} api={api} snapshot={data} connected={connected}
      initial={editing === 'new' ? undefined : editing} onSaved={() => setEditing(undefined)} onCancel={() => setEditing(undefined)} />
      : <View style={{alignItems: 'flex-start'}}><Button label="Add credential" icon="add-outline" primary disabled={busy || !connected || !data?.stores.some(store => store.available)} onPress={() => {setEditing('new'); setRemoving(undefined)}} /></View>}
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
  </View>
}

// One private mutation form is used by Secrets and contextual component setup.
export function SecretEditor({api, snapshot, connected, initial, suggestedName, destinations = [], onSaved, onCancel}: {
  api: Api; snapshot: SecretsSnapshot; connected: boolean; initial?: SecretObservation | undefined; suggestedName?: string | undefined; destinations?: readonly string[];
  onSaved(name: string): void; onCancel(): void;
}) {
  const {color} = useTheme()
  const [store, setStore] = useState<SecretStoreObservation | undefined>(() => initial
    ? snapshot.stores.find(store => store.id === initial.store && store.identity === initial.identity)
    : snapshot.stores.find(store => store.id === 'vault' && store.available) ?? snapshot.stores.find(store => store.available))
  const [revision, setRevision] = useState(initial?.revision ?? store?.revision ?? '')
  const [name, setName] = useState(initial?.name ?? suggestedName ?? ''), [value, setValue] = useState(''), [hint, setHint] = useState(initial?.hint ?? '')
  const [uses, setUses] = useState<readonly string[]>(initial?.uses ?? destinations), [item, setItem] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [linking, setLinking] = useState(false)
  const observed = snapshot.stores.find(current => current.id === store?.id && current.identity === store.identity)
  const stale = observed?.revision !== revision, collision = !initial && snapshot.entries.some(entry => entry.name === name || entry.id === name)
  const style = {color: color.ink, backgroundColor: color.panel, borderColor: color.border, borderWidth: 1, borderRadius: 10, padding: 12}
  return <View style={{gap: 12, padding: 20, borderColor: color.border, borderWidth: 1, borderRadius: 16, backgroundColor: color.surface}}>
    <Text style={{color: color.ink, fontSize: 16, fontWeight: '600'}}>{initial ? 'Replace a saved key' : 'Add a credential'}</Text>
    {!initial && snapshot.stores.length > 1 && <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 6}}>{snapshot.stores.map(candidate =>
      <Button key={candidate.id} label={candidate.name} selected={store?.id === candidate.id} disabled={busy || !candidate.available} onPress={() => {setStore(candidate); setRevision(candidate.revision); setItem(''); setValue('')}} />)}</View>}
    <Text style={{color: color.secondary}}>{store?.name ?? 'No storage available'}</Text>
    <Text style={{color: color.secondary}}>Name</Text>
    <TextInput accessibilityLabel="Credential name" placeholder="OPENROUTER_API_KEY" placeholderTextColor={color.muted} autoCapitalize="characters" autoCorrect={false}
      value={name} onChangeText={setName} editable={!initial && !busy && connected} style={style} />
    {!initial && <Text style={{color: color.secondary}}>Use a descriptive name such as OPENROUTER_API_KEY or WORK_API_TOKEN.</Text>}
    {collision && <Text style={{color: color.danger}}>This name is already saved. Choose another name or replace the existing key.</Text>}
    {!initial && !!store?.entries.length && store.writable && <Button label={linking ? 'Create a new key' : 'Use an existing store item'} disabled={busy || !connected} onPress={() => {setLinking(!linking); setValue('')}} />}
    {store?.writable && !linking ? <>
      <Text style={{color: color.secondary}}>Key value</Text>
      <TextInput accessibilityLabel="Credential value" placeholder="Paste your key" placeholderTextColor={color.muted} secureTextEntry autoCapitalize="none" autoCorrect={false} value={value} onChangeText={setValue} editable={!busy && connected} style={style} />
      <Text style={{color: color.secondary}}>Description · Optional</Text>
      <TextInput accessibilityLabel="Credential description" placeholder="What is this key for?" placeholderTextColor={color.muted} value={hint} onChangeText={setHint} editable={!busy && connected} style={style} />
      <Text style={{color: color.secondary}}>Allowed destinations</Text>
      <ConfigurationForm schema={{type: 'array', minItems: 1, maxItems: 32, items: {type: 'string'}, description: 'Exact destinations permitted to use this credential.'}}
        label="Credential destinations" value={uses} onChange={next => setUses(next as string[])} disabled={busy || !connected} />
    </> : <View style={{gap: 6}}><Text style={{color: color.secondary}}>Choose an existing item permitted for this use.</Text>{store?.entries.filter(entry => destinations.every(destination => entry.uses.includes(destination))).map(entry =>
      <Button key={entry.name} label={snapshot.entries.find(saved => saved.store === store.id && saved.identity === store.identity && saved.item === entry.name)?.name ?? entry.name}
        selected={item === entry.name} disabled={busy || !connected} onPress={() => setItem(entry.name)} />)}</View>}
    {stale && <View style={{gap: 6}}><Text style={{color: color.danger}}>The store changed while this form was open. Reload before saving.</Text>
      <Button label="Reload secret metadata" disabled={busy || !observed?.available} onPress={() => {
        const saved = snapshot.entries.find(entry => entry.id === initial?.id)
        setRevision(observed!.revision); setStore(observed); setValue(''); setUses(saved?.uses ?? destinations); setHint(saved?.hint ?? ''); setError('')
      }} /></View>}
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}><Button label={initial ? 'Replace stored credential' : store?.writable && !linking ? 'Store credential' : 'Save credential reference'} primary
      disabled={busy || !connected || !observed?.available || stale || collision || !validSecretName(name) || (store?.writable && !linking ? !value || !uses.length : !item)}
      onPress={() => {
        setBusy(true); setError('')
        const command = !store!.writable || linking ? {action: 'bind', name, revision, store: store!.id, identity: store!.identity, item}
          : initial ? {action: 'replace', id: initial.id, revision, value, uses, hint} : {action: 'create', name, revision, store: store!.id, identity: store!.identity, value, uses, hint}
        void api.resource('secrets', AbortSignal.timeout(30000), command).then(() => {setValue(''); onSaved(initial?.id ?? name)})
          .catch(() => {setValue(''); setError('The credential was not confirmed. Refresh the store and inspect the saved reference before submitting another value.')}).finally(() => setBusy(false))
      }} /><Button label="Cancel credential changes" disabled={busy} onPress={() => {setValue(''); onCancel()}} /></View>
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
  </View>
}

export function ComponentCredentialField({api, snapshot, connected, value, destination, suggestedName, managed, onChange}: {
  api: Api; snapshot: SecretsSnapshot | undefined; connected: boolean; value: string; destination: string; suggestedName?: string | undefined; managed?: boolean | undefined; onChange(name: string): void;
}) {
  const {color} = useTheme(), [adding, setAdding] = useState(false)
  const selected = snapshot?.entries.find(entry => entry.id === value)
  if (managed) return <View style={{gap: 8}}>
    <Text style={{color: color.secondary}}>Choose a unique credential name. The component stores and updates its value when you connect.</Text>
    <TextInput accessibilityLabel="Managed credential reference" value={value} onChangeText={onChange} editable={connected}
      placeholder={suggestedName ?? 'CONNECTION_CREDENTIAL'} placeholderTextColor={color.muted}
      style={{color: color.ink, borderColor: color.border, borderWidth: 1, borderRadius: 10, padding: 12}} />
    {selected && <Text style={{color: color.secondary}}>Saved credential: {selected.name}</Text>}
  </View>
  return <View style={{gap: 8}}>
    <Text style={{color: color.secondary}}>Saved key{value ? ': ' + (selected?.name ?? 'Unavailable') : ' · Choose a key'}</Text>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 6}}>{snapshot?.entries.filter(entry => entry.available && entry.uses.includes(destination)).map(entry =>
      <Button key={entry.id} label={entry.name} selected={entry.id === value} disabled={!connected} onPress={() => onChange(entry.id)} />)}
      <Button label="Add key" icon="add-outline" disabled={!connected || !snapshot?.stores.some(store => store.available)} onPress={() => setAdding(true)} /></View>
    {adding && snapshot && <SecretEditor api={api} snapshot={snapshot} connected={connected} suggestedName={suggestedName} destinations={[destination]} onSaved={name => {onChange(name); setAdding(false)}} onCancel={() => setAdding(false)} />}
  </View>
}

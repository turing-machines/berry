import {Notice} from '../ui/notice.tsx'
import {useState} from 'react'
import {ActivityIndicator, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {SettingsField, SettingsSection} from '../ui/settings.tsx'
import {TextField} from '../ui/text-field.tsx'
import {Icon} from '../ui/icon.tsx'
import type {Api} from '../../../shared/api.ts'
import type {SecretsSnapshot, SecretObservation, SecretStoreObservation} from '../../../../machine/secrets.ts'
import {validSecretName} from '../../../../machine/secret-names.ts'
import {useResource} from '../resource.ts'
import {readSecrets} from '../../../../server/observations.ts'

import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {ConfigurationForm} from './configuration-form.tsx'

export function SecretSettings({api}: {api: Api}) {
  const snapshot = useResource(api, 'secrets', true, readSecrets)
  const {color, scaled, font, radius} = useStyle(), [editing, setEditing] = useState<SecretObservation | 'new'>(), [removing, setRemoving] = useState<SecretObservation>()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const data = snapshot.value, entries = data?.entries ?? [], connected = snapshot.connected
  return <View style={{gap: scaled(18)}}>
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: scaled(24), fontWeight: font.weight.semibold}}>Secrets</Text>
    <Text style={{color: color.secondary, lineHeight: scaled(21)}}>Saved keys for this machine. Components use a reference; values stay in the selected vault.</Text>
    {!connected && <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(10)}}><ActivityIndicator size="small" color={color.muted} />
      <Text style={{color: color.secondary}}>{data ? 'Reconnecting… Showing the last observed secrets.' : 'Loading secrets…'}</Text></View>}
    {data?.imports.map(item => <Text key={item.name} style={{color: color.noticeInk}}>{item.name}: {item.reason}</Text>)}
    {data?.stores.filter(store => !store.available).map(store => <Text key={store.id} style={{color: color.danger}}>{store.name}: {store.reason}</Text>)}
    {connected && !data?.stores.length && <Text style={{color: color.secondary}}>Install or enable a secret storage component in Components to save keys.</Text>}
    {connected && !entries.length && !editing && <View style={{padding: scaled(24), gap: scaled(8), borderRadius: radius(14), backgroundColor: color.surface}}>
      <Icon name="key" size={28} color={color.muted} /><Text style={{color: color.ink, fontWeight: font.weight.semibold}}>No secrets saved yet</Text>
      <Text style={{color: color.secondary}}>Add a credential when a component or connection needs one.</Text>
    </View>}
    {entries.map(entry => {
      const store = data?.stores.find(store => store.id === entry.store && store.identity === entry.identity)
      return <View key={entry.id} style={{gap: scaled(10), padding: scaled(18), borderColor: color.border, borderWidth: 1, borderRadius: radius(14), backgroundColor: color.surface}}>
        <View style={{flexDirection: 'row', gap: scaled(10), alignItems: 'center'}}><Icon name="key" size={20} color={color.accent} /><Text style={{color: color.ink, fontWeight: font.weight.semibold, flexShrink: 1}}>{entry.name}</Text></View>
        <Text style={{color: color.secondary}}>{store?.name ?? entry.store}{entry.available ? '' : ' · Unavailable'}</Text>
        {!!entry.hint && <Text style={{color: color.secondary}}>{entry.hint}</Text>}
        <Text style={{color: color.secondary, fontSize: scaled(12)}}>Allowed destinations: {entry.uses.join(', ') || 'Unavailable'}</Text>
        {store?.writable && <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(6)}}>
          <Button label={`Replace credential ${entry.name}`} icon="edit" disabled={busy || !connected || !entry.available} onPress={() => {setEditing(entry); setRemoving(undefined); setError('')}} />
          <Button label={`Remove credential ${entry.name}`} icon="delete" disabled={busy || !connected || !entry.available} onPress={() => {setRemoving(entry); setEditing(undefined); setError('')}} />
        </View>}
        {removing?.id === entry.id && <View style={{gap: scaled(8)}}><Text style={{color: color.danger}}>Connections using this key may stop working. Remove it?</Text>
          {removing.revision !== entry.revision && <Text style={{color: color.danger}}>The store changed. Cancel and inspect the saved key before removing it.</Text>}
          <View style={{flexDirection: 'row', gap: scaled(8)}}><Button label="Confirm credential removal" disabled={busy || !connected || removing.revision !== entry.revision} onPress={() => {
            setBusy(true); setError(''); void api.resource('secrets', AbortSignal.timeout(30000), {action: 'remove', id: removing.id, revision: removing.revision})
              .then(() => setRemoving(undefined)).catch(() => setError('Removal could not be confirmed. Inspect the current store before trying again.')).finally(() => setBusy(false))
          }} /><Button label="Keep credential" disabled={busy} onPress={() => setRemoving(undefined)} /></View>
        </View>}
      </View>
    })}
    {editing && data ? <SecretEditor key={editing === 'new' ? 'new' : editing.id} api={api} snapshot={data} connected={connected}
      initial={editing === 'new' ? undefined : editing} onSaved={() => setEditing(undefined)} onCancel={() => setEditing(undefined)} />
      : <View style={{alignItems: 'flex-start'}}><Button label="Add credential" icon="add" primary disabled={busy || !connected || !data?.stores.some(store => store.available)} onPress={() => {setEditing('new'); setRemoving(undefined)}} /></View>}
    {!!error && <Notice>{error}</Notice>}
  </View>
}

// One private mutation form is used by Secrets and contextual component setup.
export function SecretEditor({api, snapshot, connected, initial, suggestedName, destinations = [], onSaved, onCancel}: {
  api: Api; snapshot: SecretsSnapshot; connected: boolean; initial?: SecretObservation | undefined; suggestedName?: string | undefined; destinations?: readonly string[];
  onSaved(name: string): void; onCancel(): void;
}) {
  const {color, scaled} = useStyle()
  const [store, setStore] = useState<SecretStoreObservation | undefined>(() => initial
    ? snapshot.stores.find(store => store.id === initial.store && store.identity === initial.identity)
    : snapshot.stores.find(store => store.id === 'vault' && store.available) ?? snapshot.stores.find(store => store.available))
  const [revision, setRevision] = useState(initial?.revision ?? store?.revision ?? '')
  const [name, setName] = useState(initial?.name ?? suggestedName ?? ''), [value, setValue] = useState(''), [hint, setHint] = useState(initial?.hint ?? '')
  const [uses, setUses] = useState<readonly string[]>(initial?.uses ?? destinations), [item, setItem] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [linking, setLinking] = useState(false)
  const observed = snapshot.stores.find(current => current.id === store?.id && current.identity === store.identity)
  const stale = observed?.revision !== revision, collision = !initial && snapshot.entries.some(entry => entry.name === name || entry.id === name)
  return <SettingsSection title={initial ? 'Replace a saved key' : 'Add a credential'}>
    {!initial && snapshot.stores.length > 1 && <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(6)}}>{snapshot.stores.map(candidate =>
      <Button key={candidate.id} label={candidate.name} selected={store?.id === candidate.id} disabled={busy || !candidate.available} onPress={() => {setStore(candidate); setRevision(candidate.revision); setItem(''); setValue('')}} />)}</View>}
    <Text style={{color: color.secondary}}>{store?.name ?? 'No storage available'}</Text>
    <SettingsField label="Name" accessibilityLabel="Credential name" placeholder="OPENROUTER_API_KEY" autoCapitalize="characters" autoCorrect={false}
      value={name} onChangeText={setName} editable={!initial && !busy && connected}
      description={!initial ? 'Use a descriptive name such as OPENROUTER_API_KEY or WORK_API_TOKEN.' : undefined}
      error={collision ? 'This name is already saved. Choose another name or replace the existing key.' : undefined} />
    {!initial && !!store?.entries.length && store.writable && <Button label={linking ? 'Create a new key' : 'Use an existing store item'} disabled={busy || !connected} onPress={() => {setLinking(!linking); setValue('')}} />}
    {store?.writable && !linking ? <>
      <SettingsField label="Key value" accessibilityLabel="Credential value" placeholder="Paste your key" secureTextEntry autoCapitalize="none" autoCorrect={false} value={value} onChangeText={setValue} editable={!busy && connected} />
      <SettingsField label="Description · Optional" accessibilityLabel="Credential description" placeholder="What is this key for?" value={hint} onChangeText={setHint} editable={!busy && connected} />
      <Text style={{color: color.secondary}}>Allowed destinations</Text>
      <ConfigurationForm schema={{type: 'array', minItems: 1, maxItems: 32, items: {type: 'string'}, description: 'Exact destinations permitted to use this credential.'}}
        label="Credential destinations" value={uses} onChange={next => setUses(next as string[])} disabled={busy || !connected} />
    </> : <View style={{gap: scaled(6)}}><Text style={{color: color.secondary}}>Choose an existing item permitted for this use.</Text>{store?.entries.filter(entry => destinations.every(destination => entry.uses.includes(destination))).map(entry =>
      <Button key={entry.name} label={snapshot.entries.find(saved => saved.store === store.id && saved.identity === store.identity && saved.item === entry.name)?.name ?? entry.name}
        selected={item === entry.name} disabled={busy || !connected} onPress={() => setItem(entry.name)} />)}</View>}
    {stale && <View style={{gap: scaled(6)}}><Text style={{color: color.danger}}>The store changed while this form was open. Reload before saving.</Text>
      <Button label="Reload secret metadata" disabled={busy || !observed?.available} onPress={() => {
        const saved = snapshot.entries.find(entry => entry.id === initial?.id)
        setRevision(observed!.revision); setStore(observed); setValue(''); setUses(saved?.uses ?? destinations); setHint(saved?.hint ?? ''); setError('')
      }} /></View>}
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(8)}}><Button label={initial ? 'Replace stored credential' : store?.writable && !linking ? 'Store credential' : 'Save credential reference'} primary
      disabled={busy || !connected || !observed?.available || stale || collision || !validSecretName(name) || (store?.writable && !linking ? !value || !uses.length : !item)}
      onPress={() => {
        setBusy(true); setError('')
        const command = !store!.writable || linking ? {action: 'bind', name, revision, store: store!.id, identity: store!.identity, item}
          : initial ? {action: 'replace', id: initial.id, revision, value, uses, hint} : {action: 'create', name, revision, store: store!.id, identity: store!.identity, value, uses, hint}
        void api.resource('secrets', AbortSignal.timeout(30000), command).then(() => {setValue(''); onSaved(initial?.id ?? name)})
          .catch(() => {setValue(''); setError('The credential was not confirmed. Refresh the store and inspect the saved reference before submitting another value.')}).finally(() => setBusy(false))
      }} /><Button label="Cancel credential changes" disabled={busy} onPress={() => {setValue(''); onCancel()}} /></View>
    {!!error && <Notice>{error}</Notice>}
  </SettingsSection>
}

export function ComponentCredentialField({api, snapshot, connected, value, destination, suggestedName, managed, onChange}: {
  api: Api; snapshot: SecretsSnapshot | undefined; connected: boolean; value: string; destination: string; suggestedName?: string | undefined; managed?: boolean | undefined; onChange(name: string): void;
}) {
  const {color, scaled} = useStyle(), [adding, setAdding] = useState(false)
  const selected = snapshot?.entries.find(entry => entry.id === value)
  if (managed) return <View style={{gap: scaled(8)}}>
    <TextField accessibilityLabel="Managed credential reference" value={value} onChangeText={onChange} editable={connected}
      placeholder={suggestedName ?? 'CONNECTION_CREDENTIAL'}
      description="Choose a unique credential name. The component stores and updates its value when you connect." />
    {selected && <Text style={{color: color.secondary}}>Saved credential: {selected.name}</Text>}
  </View>
  return <View style={{gap: scaled(8)}}>
    <Text style={{color: color.secondary}}>Saved key{value ? ': ' + (selected?.name ?? 'Unavailable') : ' · Choose a key'}</Text>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(6)}}>{snapshot?.entries.filter(entry => entry.available && entry.uses.includes(destination)).map(entry =>
      <Button key={entry.id} label={entry.name} selected={entry.id === value} disabled={!connected} onPress={() => onChange(entry.id)} />)}
      <Button label="Add key" icon="add" disabled={!connected || !snapshot?.stores.some(store => store.available)} onPress={() => setAdding(true)} /></View>
    {adding && snapshot && <SecretEditor api={api} snapshot={snapshot} connected={connected} suggestedName={suggestedName} destinations={[destination]} onSaved={name => {onChange(name); setAdding(false)}} onCancel={() => setAdding(false)} />}
  </View>
}

import {useState} from 'react'
import {ScrollView, Text, TextInput, View} from 'react-native'
import type {Api} from '../../../shared/api.ts'
import type {ComponentPackage, ComponentRecord, ComponentRequest, ComponentSnapshot} from '../../../../machine/components.ts'
import type {InstalledComponentView} from '../../../../machine/ui/components.ts'
import type {Json} from '../../../../machine/memory/value.ts'
import {useResource} from '../resource.ts'
import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'
import {BrowserPane} from './browser.tsx'

export function ComponentSettings({api}: {api: Api}) {
  const {color} = useTheme(), snapshot = useResource<ComponentSnapshot>(api, 'components', true)
  const [source, setSource] = useState(''), [integrity, setIntegrity] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  return <View style={{gap: 14, maxWidth: 900}}>
    <Text style={{color: color.ink, fontSize: 18}}>Installed components</Text>
    <Text style={{color: color.secondary}}>Changes apply when the machine is reopened. Current work keeps its accepted resources. Removing a component preserves its data and history.</Text>
    {!snapshot.connected && <Text style={{color: color.muted}}>Waiting for component management…</Text>}
    {snapshot.value && <ComponentPermissions api={api} snapshot={snapshot.value} connected={snapshot.connected} />}
    {(snapshot.value?.selections ?? []).map(record => <ComponentSetting key={record.id} api={api} record={record}
      packages={snapshot.value!.packages} connected={snapshot.connected}
      observation={snapshot.value!.activation.bindings.find(item => item.id === record.id)} />)}
    <Text style={{color: color.ink, fontWeight: '600'}}>Add a component package</Text>
    <Text style={{color: color.secondary}}>Acquire an exact release from a local file or HTTPS address. Acquisition adds the package to the catalog; installation is a separate choice.</Text>
    <TextInput accessibilityLabel="Component package source" placeholder="File path or HTTPS address" placeholderTextColor={color.muted} value={source} onChangeText={setSource}
      style={{color: color.ink, borderColor: color.border, borderWidth: 1, padding: 10}} />
    <TextInput accessibilityLabel="Component package integrity" placeholder="Expected sha256 digest" placeholderTextColor={color.muted} value={integrity} onChangeText={setIntegrity}
      style={{color: color.ink, borderColor: color.border, borderWidth: 1, padding: 10}} />
    <Button label="Acquire component package" disabled={busy || !snapshot.connected || !source || !integrity} onPress={() => {
      setBusy(true); setError('')
      void api.resource('components', AbortSignal.timeout(60000), {action: 'acquire', source, integrity})
        .catch(error => setError(error instanceof Error ? error.message : 'Package acquisition is unconfirmed. Refresh the catalog before trying again.'))
        .finally(() => setBusy(false))
    }} />
    {(snapshot.value?.packages ?? []).filter(pkg => !pkg.release && !snapshot.value!.selections.some(item => item.id === pkg.id)).map(pkg =>
      <ComponentSetting key={`${pkg.id}/${pkg.revision}`} api={api} packages={[pkg]} connected={snapshot.connected}
        record={{id: pkg.id, version: 0, selection: null}} />)}
    {(snapshot.value?.packages ?? []).filter(pkg => pkg.release).map(pkg => <PackageInstaller key={`${pkg.id}/${pkg.revision}`}
      api={api} pkg={pkg} records={snapshot.value!.selections} connected={snapshot.connected} />)}
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
  </View>
}

function PackageInstaller({api, pkg, records, connected}: {api: Api; pkg: ComponentPackage; records: readonly ComponentRecord[]; connected: boolean}) {
  const {color} = useTheme(), [id, setId] = useState(pkg.id.split('/').at(-1)!)
  const existing = records.find(record => record.id === id)
  return <View style={{gap: 10}}>
    <Text style={{color: color.ink}}>Install {pkg.id}</Text>
    <Text style={{color: color.secondary}}>Choose a local instance name. Each instance has its own settings and capability names, such as {id || 'device'}.transcribe.</Text>
    <TextInput accessibilityLabel={`${pkg.id} instance name`} value={id} onChangeText={setId}
      style={{color: color.ink, borderColor: color.border, borderWidth: 1, padding: 10}} />
    {existing?.selection ? <Text style={{color: color.secondary}}>This name is already installed. Choose another name or edit its settings above.</Text>
      : !!id && <ComponentSetting key={id} api={api} packages={[pkg]} candidate={pkg} connected={connected}
        record={existing ?? {id, version: 0, selection: null}} />}
  </View>
}

function ComponentSetting({api, record, packages, candidate, connected, observation}: {api: Api; record: ComponentRecord; packages: readonly ComponentPackage[]; candidate?: ComponentPackage; connected: boolean;
  observation?: ComponentSnapshot['activation']['bindings'][number] | undefined}) {
  const {color} = useTheme()
  const [draft, setDraft] = useState<string>(), [editing, setEditing] = useState<ComponentRecord>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const current = editing ?? record, pkg = current.selection?.package ?? candidate ?? packages.find(item => item.id === current.id)
  const [revision, setRevision] = useState<string>()
  const selectedPackage = packages.find(item => item.id === pkg?.id && item.revision === revision) ?? pkg
  const request = (configuration?: Json): ComponentRequest => ({package: selectedPackage!.id, revision: selectedPackage!.revision,
    enabled: current.selection?.enabled ?? true,
    ...(current.selection ? {dependencies: current.selection.dependencies} : {}),
    ...(configuration === undefined ? current.selection?.configuration === undefined ? {} : {configuration: current.selection.configuration} : {configuration})})
  const select = async (selection: ComponentRequest | null) => {
    setBusy(true); setError('')
    try {
      await api.resource('components', AbortSignal.timeout(30000), {id: current.id, version: current.version, selection} as Json)
      setDraft(undefined); setEditing(undefined); setRevision(undefined)
    } catch (error) {setError(error instanceof Error ? error.message : 'Selection acknowledgement is missing. Refresh before choosing again.')}
    finally {setBusy(false)}
  }
  const update = (value: string) => {setEditing(current); setDraft(value)}
  const save = () => {
    try {void select(request(draft === undefined ? current.selection?.configuration
      ?? (selectedPackage?.configuration?.type === 'array' ? [] : selectedPackage?.configuration || selectedPackage?.release ? {} : undefined) : JSON.parse(draft) as Json))}
    catch {setError('Enter valid JSON configuration. Nothing was saved.')}
  }
  const fields = selectedPackage?.configuration?.properties
  const simple = !!fields && Object.values(fields).every(field => ['string', 'boolean'].includes(field.type ?? ''))
  let parsed: Record<string, Json> = {}
  try {parsed = JSON.parse(draft ?? JSON.stringify(current.selection?.configuration ?? {})) as Record<string, Json>} catch { /* Preserve an incomplete draft. */ }
  return <View testID={`component-${record.id}`} style={{gap: 10, padding: 16, borderColor: color.border, borderWidth: 1, borderRadius: 12}}>
    <Text style={{color: color.ink, fontWeight: '600'}}>{record.id}</Text>
    <Text style={{color: color.secondary}}>{record.selection ? record.selection.enabled ? 'Installed' : 'Disabled' : record.version ? 'Removed' : 'Available to install'}
      {observation ? ` · Binding: ${observation.status}` : ''}{observation && observation.appliedVersion !== record.version ? ' · Change pending' : ''}</Text>
    {!!observation?.reason && <Text style={{color: color.danger}}>{observation.reason}</Text>}
    {editing && editing.version !== record.version && <Text style={{color: color.danger}}>The saved selection changed while you were editing. Your draft is preserved; cancel and reload before saving.</Text>}
    {pkg && <>
      <Text selectable style={{color: color.muted}}>Package: {pkg.id} · Revision: {selectedPackage!.revision}</Text>
      {packages.filter(item => item.id === pkg.id && item.revision !== selectedPackage!.revision).map(item =>
        <Button key={item.revision} label={`Choose revision ${item.revision}`} disabled={busy} onPress={() => {setEditing(current); setRevision(item.revision)}} />)}
      {!!selectedPackage?.configuration?.description && <Text style={{color: color.secondary}}>{selectedPackage.configuration.description}</Text>}
      {simple ? Object.entries(fields!).map(([name, field]) => <View key={name} style={{gap: 4}}>
        <Text style={{color: color.secondary}}>{field.description ?? name}</Text>
        {field.type === 'boolean' ? <Button label={`${name}: ${parsed[name] === true ? 'On' : 'Off'}`} disabled={busy}
          onPress={() => update(JSON.stringify({...parsed, [name]: parsed[name] !== true}, null, 2))} />
          : <TextInput accessibilityLabel={`${record.id} ${name}`} value={typeof parsed[name] === 'string' ? parsed[name] as string : ''}
            onChangeText={value => {const next = {...parsed}; if (value) next[name] = value; else delete next[name]; update(JSON.stringify(next, null, 2))}}
            style={{color: color.ink, borderColor: color.border, borderWidth: 1, padding: 10}} />}
      </View>) : (selectedPackage?.configuration || pkg.release) && <TextInput accessibilityLabel={`${record.id} configuration`} multiline
        value={draft ?? JSON.stringify(current.selection?.configuration ?? (selectedPackage?.configuration?.type === 'array' ? [] : {}), null, 2)} onChangeText={update}
        style={{color: color.ink, minHeight: 100, fontFamily: 'monospace', borderColor: color.border, borderWidth: 1, padding: 10}} />}
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
        <Button label={record.selection ? `Save ${record.id} settings` : `Install ${record.id}`} disabled={busy || !connected || !!editing && editing.version !== record.version} onPress={save} />
        {record.selection && <Button label={`${record.selection.enabled ? 'Disable' : 'Enable'} ${record.id}`} disabled={busy || !connected}
          onPress={() => {void select({...request(), enabled: !record.selection!.enabled})}} />}
        {record.selection && <Button label={`Remove component ${record.id}`} disabled={busy || !connected} onPress={() => {void select(null)}} />}
        {editing && <Button label={`Cancel ${record.id} changes`} disabled={busy} onPress={() => {setDraft(undefined); setEditing(undefined); setRevision(undefined); setError('')}} />}
      </View>
    </>}
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
  </View>
}

function ComponentPermissions({api, snapshot, connected}: {api: Api; snapshot: ComponentSnapshot; connected: boolean}) {
  const {color} = useTheme(), selected = snapshot.permissions.selected
  const [draft, setDraft] = useState<{version: number; permissions: readonly string[]}>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const current = draft ?? selected
  const candidates = [...new Set([...selected.permissions, ...snapshot.selections.flatMap(record => record.selection?.package.capabilities
    .map(name => record.selection!.package.release ? record.id + '.' + name : name) ?? [])])].sort()
  return <View style={{gap: 8, padding: 16, borderColor: color.border, borderWidth: 1, borderRadius: 12}}>
    <Text style={{color: color.ink, fontWeight: '600'}}>Agent access</Text>
    <Text style={{color: color.secondary}}>Choose which capabilities may be granted to newly prepared agents. Installation alone grants no access. Changes apply when the machine is reopened; accepted work keeps its exact grants.</Text>
    {selected.version !== snapshot.permissions.applied.version && <Text style={{color: color.secondary}}>Permission changes pending</Text>}
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>{candidates.map(id => <Button key={id}
      label={`${current.permissions.includes(id) ? 'Allowed' : 'Blocked'}: ${id}`} disabled={busy || !connected}
      onPress={() => setDraft({version: current.version, permissions: current.permissions.includes(id)
        ? current.permissions.filter(item => item !== id) : [...current.permissions, id]})} />)}</View>
    {draft && <>
      {draft.version !== selected.version && <Text style={{color: color.danger}}>Permissions changed while you were editing. Cancel to reload; your draft has not been saved.</Text>}
      <Button label="Save agent access" disabled={busy || !connected || draft.version !== selected.version} onPress={() => {
        setBusy(true); setError('')
        void api.resource('components', AbortSignal.timeout(30000), {action: 'permissions', ...draft})
          .then(() => setDraft(undefined)).catch(error => setError(error instanceof Error ? error.message : 'Authorization acknowledgement is missing. Read the saved permissions before trying again.'))
          .finally(() => setBusy(false))
      }} />
      <Button label="Cancel access changes" disabled={busy} onPress={() => {setDraft(undefined); setError('')}} />
    </>}
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
  </View>
}

export function ComponentViewPane({api, view, close}: {api: Api; view: InstalledComponentView; close(): void}) {
  const {color} = useTheme(), observation = useResource<Json>(api, view.resource, view.available && view.profile === 'json')
  if (view.available && view.profile === 'browser') return <BrowserPane api={api} resource={view.resource} close={close} />
  return <ScrollView style={{flex: 1}} contentContainerStyle={{padding: 24, gap: 12}}>
    <Text style={{color: color.ink, fontSize: 20}}>{view.title}</Text><Button label="Close component view" onPress={close} />
    <Text selectable style={{color: color.secondary}}>{view.available && view.profile === 'json'
      ? observation.value === undefined ? 'Waiting for an observation…' : JSON.stringify(observation.value, null, 2)
      : view.reason ?? 'This client does not support the component view.'}</Text>
  </ScrollView>
}

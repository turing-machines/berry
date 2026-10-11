import {useEffect, useMemo, useState, useSyncExternalStore} from 'react'
import {Text, TextInput, View} from 'react-native'
import type {Api} from '../../../shared/api.ts'
import type {Snapshot} from '../client.ts'
import type {Environment} from '../platform/contracts.ts'
import {BundleInstaller} from '../bundle-installer.ts'
import {useTheme} from '../ui/theme.tsx'
import {Dialog} from '../platform/dialog'
import {Checkbox} from '../platform/checkbox'
import {Button} from '../ui/button.tsx'
import {Details, StatusLabel} from '../ui/collection.tsx'
import {useResource} from '../resource.ts'

function publishedBundles(value: unknown): readonly string[] {
  const bundles = (value as {bundles?: unknown} | null)?.bundles
  if (!Array.isArray(bundles) || bundles.some(item => typeof item !== 'string')) throw new Error('Published bundle list is unavailable')
  return bundles
}

export function BundleInstall({api, state, environment, refresh, open, configure}: {
  api: Api; state: Snapshot; environment: Environment; refresh(): Promise<void>; open(id: string): void; configure(required?: readonly string[]): void
}) {
  const {color} = useTheme(), [shown, setShown] = useState(false)
  const installer = useMemo(() => new BundleInstaller(api, environment, state.machineId!, state.generation!), [api, environment, state.machineId, state.generation])
  const form = useSyncExternalStore(installer.subscribe, installer.snapshot)
  const catalog = useResource(api, 'configuration', shown && !!state.resources?.includes('configuration'), publishedBundles)
  useEffect(() => {void installer.load(); return () => installer.close()}, [installer])
  const {proposal, inspection, installed, busy} = form, connected = state.status === 'connected'
  const needsSetup = inspection && (inspection.problems.length > 0 || inspection.permissions.some(item => !item.available))
  const allowed = inspection && !inspection.problems.length && inspection.permissions.every(item => proposal?.permissions.includes(item.id))
  const agents = Object.entries(inspection?.package.agents ?? {})
  return <View style={{gap: 8}}>
    <Button label={proposal && !installed ? 'Finish installation' : 'Install a bundle'} icon="add-outline" disabled={!form.ready || !connected}
      onPress={() => {setShown(true)}} />
    {proposal && !installed && <Text style={{color: color.secondary, fontSize: 12}}>Unfinished: {inspection?.package.name ?? proposal.name}</Text>}
    {shown && <Dialog title={installed ? 'Installed' : proposal?.review ? 'Confirm installation' : 'Install a bundle'} close={() => setShown(false)}>
      {!proposal ? <>
        <Text style={{color: color.secondary, lineHeight: 22}}>Choose a Berry bundle to add agents or a reusable library. You will review its contents and access before installing.</Text>
        {!!catalog.value?.length && <View style={{gap: 8}}>
          <Text style={{color: color.ink, fontWeight: '600'}}>Included with this machine</Text>
          {catalog.value.map(selector => <Button key={selector} label={selector} disabled={busy || !connected || !catalog.connected}
            onPress={() => {void installer.choosePublished(selector)}} />)}
        </View>}
        {!!catalog.error && <Text style={{color: color.danger}}>{catalog.error}</Text>}
        <Button label="Choose bundle file" primary disabled={busy || !connected || !environment.pickBundle} onPress={() => {void installer.choose()}} />
        <Text style={{color: color.muted, fontSize: 12}}>Bundle or JSON file · up to 64 MiB</Text>
      </> : <>
        <Text accessibilityRole="header" style={{fontSize: 20, fontWeight: '600', color: color.ink}}>{inspection?.package.name ?? proposal.name}</Text>
        {inspection && <Text style={{color: color.secondary}}>Version {inspection.package.version}</Text>}
        {!!inspection?.package.description && <Text style={{color: color.secondary, lineHeight: 22}}>{inspection.package.description}</Text>}
        {agents.map(([id, agent]) => <View key={id} style={{padding: 12, gap: 6, borderWidth: 1, borderColor: color.border, borderRadius: 12}}>
          <Text style={{color: color.ink, fontSize: 16, fontWeight: '600'}}>{agent.title}</Text>
          <Text style={{color: color.secondary, lineHeight: 21}}>{agent.description}</Text>
        </View>)}
        {inspection && !agents.length && <Text style={{color: color.secondary, lineHeight: 22}}>This is a reusable library. Its exported operations and content can be used by agents and supported component views.</Text>}
        {!installed && <>
          <Text style={{color: color.secondary, lineHeight: 22}}>Install only bundles you trust. Package names and descriptions are supplied by their authors.</Text>
          {!!inspection?.requirements?.length && <Text style={{color: color.ink, fontWeight: '600', marginTop: 8}}>Connections</Text>}
          {inspection?.requirements?.map(item => <BundleConnection key={item.name} name={item.name} binding={item.binding} targets={form.targets ?? []}
            disabled={busy || !connected || !!proposal.uncertain} select={binding => {void installer.connection(item.name, binding)}} />)}
          {!!inspection?.permissions.length && <Text style={{color: color.ink, fontWeight: '600', marginTop: 8}}>Required access</Text>}
          {inspection?.permissions.map(item => <View key={item.id} style={{gap: 3, marginBottom: 8}}>
            <Checkbox label={item.title} accessibilityLabel={`Allow ${item.title}`} checked={proposal.permissions.includes(item.id)}
              disabled={busy || !connected || !!proposal.review || !!proposal.uncertain} change={() => {void installer.permission(item.id)}} />
            <Text style={{color: color.secondary, fontSize: 13, lineHeight: 20, paddingHorizontal: 12}}>{item.description}</Text>
            {!item.available && <StatusLabel label="Needs setup" attention />}
            <Details><Text selectable style={{color: color.secondary, fontSize: 12}}>{item.id}{item.reason ? `\n${item.reason}` : ''}</Text></Details>
          </View>)}
          {needsSetup && <>
            <StatusLabel label="Needs setup" attention />
            <Text style={{color: color.secondary, lineHeight: 22}}>{inspection.problems.length
              ? 'Resolve the reported setup problems before installing.'
              : 'You can add this bundle now. Its agents will be available after the required connections are configured and the machine reopens. Only the access selected here will be used.'}</Text>
            <Button label="Open component settings" icon="settings-outline" onPress={() => {setShown(false); configure(inspection.permissions.filter(item => !item.available).map(item => item.id))}} />
          </>}
          {!!inspection?.problems.length && <Details>{inspection.problems.map((problem, index) => <Text key={index} selectable style={{color: color.secondary, fontSize: 12}}>{problem}</Text>)}</Details>}
          {proposal.uncertain && <Text accessibilityRole="alert" style={{color: color.noticeInk, backgroundColor: color.notice, padding: 12}}>Installation has not been confirmed. Check its status; your original proposal is saved.</Text>}
          {proposal.review && !proposal.uncertain && <Text style={{color: color.secondary, lineHeight: 22}}>{agents.length ? `Install ${agents.map(([, agent]) => agent.title).join(', ')} with the access shown above?` : 'Install this library?'} This does not start a conversation.</Text>}
          <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 6}}>
            {proposal.uncertain ? <Button label="Check installation status" primary disabled={busy || !connected} onPress={() => {void installer.refresh().then(refresh)}} />
              : proposal.review ? <Button label={busy ? 'Installing…' : 'Install'} primary disabled={busy || !connected} onPress={() => {void installer.confirm().then(refresh)}} />
                : <Button label={busy ? 'Preparing…' : 'Review installation'} primary disabled={busy || !connected || !allowed} onPress={() => {void installer.review()}} />}
            <Button label={proposal.review ? 'Change access' : 'Check setup again'} disabled={busy || !connected || !!proposal.uncertain} onPress={() => {void installer.refresh()}} />
          </View>
        </>}
        {installed && <>
          <StatusLabel label={!proposal.prepared && agents.length ? 'Added · needs setup' : 'Installed'} attention={!proposal.prepared && agents.length > 0} />
          {!proposal.prepared && agents.length > 0 && <Text style={{color: color.secondary, lineHeight: 22}}>Find these agents in All agents. Finish their connection setup and reopen the machine when you are ready.</Text>}
          {state.agents?.filter(agent => agent.selection?.id === proposal.id).map(agent => <Button key={agent.id} label={`Open ${agent.title ?? agent.name}`} primary
            disabled={!agent.available || !connected || busy} onPress={() => {setShown(false); void installer.discard(); open(agent.id)}} />)}
          <Button label="Done" onPress={() => {setShown(false); void installer.discard()}} />
        </>}
        <Details><Text selectable style={{color: color.secondary, fontSize: 12}}>File: {proposal.name}{'\n'}Content: {proposal.root}{'\n'}Installation: {proposal.id}</Text></Details>
        {!installed && <Button label="Discard proposal" disabled={busy || !!proposal.uncertain} onPress={() => {void installer.discard()}} />}
      </>}
      {!!form.error && <View accessibilityRole="alert" style={{gap: 5}}><Text style={{color: color.danger}}>Installation needs attention.</Text>
        <Text selectable style={{color: color.secondary, fontSize: 13}}>{form.error}</Text>
        {!proposal && <Button label="Try another file" disabled={busy} onPress={() => {void installer.choose()}} />}
      </View>}
    </Dialog>}
  </View>
}

function BundleConnection({name, binding, targets, disabled, select}: {
  name: string; binding: string; targets: Awaited<ReturnType<Api['targets']>>; disabled: boolean; select(binding: string): void
}) {
  const {color} = useTheme(), [search, setSearch] = useState('')
  const target = targets.find(item => item.id === binding)
  const matches = targets.filter(item => [item.id, item.definition.title, item.definition.name, item.definition.description]
    .some(value => value?.toLowerCase().includes(search.trim().toLowerCase())))
  return <View style={{gap: 6, padding: 12, borderWidth: 1, borderColor: color.border, borderRadius: 12}}>
    <Text style={{color: color.ink, fontWeight: '600'}}>{name}</Text>
    <Text selectable style={{color: color.secondary}}>{target?.definition.title ?? target?.definition.name ?? binding}</Text>
    <Details label={`Choose connection for ${name}`}>
      <TextInput accessibilityLabel={`Search connections for ${name}`} placeholder="Search installed capabilities" placeholderTextColor={color.muted}
        value={search} onChangeText={setSearch} editable={!disabled} style={{color: color.ink, padding: 10, borderWidth: 1, borderColor: color.border, borderRadius: 8}} />
      {matches.slice(0, 20).map(item => <Button key={item.id} label={`${item.definition.title ?? item.definition.name} · ${item.id}`}
        selected={item.id === binding} disabled={disabled} onPress={() => select(item.id)} />)}
      {matches.length > 20 && <Text style={{color: color.secondary}}>Refine the search to see more connections.</Text>}
      {!matches.length && <Text style={{color: color.secondary}}>No matching installed capabilities.</Text>}
      {binding !== name && <Button label="Use authored connection" disabled={disabled} onPress={() => select(name)} />}
    </Details>
  </View>
}

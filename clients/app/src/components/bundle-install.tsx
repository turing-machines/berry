import {useEffect, useMemo, useState, useSyncExternalStore} from 'react'
import {View} from 'react-native'
import {Text, TextInput} from '../ui/text.tsx'
import {Icon} from '../ui/icon.tsx'
import type {Api} from '../../../shared/api.ts'
import type {Snapshot} from '../client.ts'
import type {Environment} from '../platform/contracts.ts'
import {BundleInstaller} from '../bundle-installer.ts'
import {useStyle} from '../ui/style.tsx'
import {Dialog} from '../platform/dialog'
import {Button} from '../ui/button.tsx'
import {Details, StatusLabel, listText} from '../ui/collection.tsx'
import {AgentIcon} from './agent-icon.tsx'
import {useResource} from '../resource.ts'

function publishedBundles(value: unknown): readonly string[] {
  const bundles = (value as {bundles?: unknown} | null)?.bundles
  if (!Array.isArray(bundles) || bundles.some(item => typeof item !== 'string')) throw new Error('Published bundle list is unavailable')
  return bundles
}

export function BundleInstall({api, state, environment, refresh, open, configure}: {
  api: Api; state: Snapshot; environment: Environment; refresh(): Promise<void>; open(id: string): void; configure(required?: readonly string[]): void
}) {
  const {color, scaled, font, radius} = useStyle(), [shown, setShown] = useState(false)
  const installer = useMemo(() => new BundleInstaller(api, environment, state.machineId!, state.generation!), [api, environment, state.machineId, state.generation])
  const form = useSyncExternalStore(installer.subscribe, installer.snapshot)
  const catalog = useResource(api, 'configuration', shown && !!state.resources?.includes('configuration'), publishedBundles)
  useEffect(() => {void installer.load(); return () => installer.close()}, [installer])
  const {proposal, inspection, installed, busy} = form, connected = state.status === 'connected'
  const missing = inspection?.permissions.filter(item => !item.available && !item.optional).map(item => item.id) ?? []
  const needsSetup = inspection && (inspection.problems.length > 0 || missing.length > 0)
  const allowed = inspection && !inspection.problems.length
  const agents = Object.entries(inspection?.package.agents ?? {}), titles = agents.map(([, agent]) => agent.title)
  // A proposal left with the dialog closed is unfinished; an open one is simply in progress.
  const unfinished = !!proposal && !installed && !shown
  const pendingSetup = !!proposal && installed && !proposal.prepared && agents.length > 0
  const openable = proposal && installed ? state.agents?.filter(agent => agent.selection?.id === proposal.id) ?? [] : []
  const setUp = () => {setShown(false); configure(missing)}
  const done = () => {setShown(false); void installer.discard()}
  const actions = {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: scaled(8), marginTop: scaled(4)} as const
  return <View style={{gap: scaled(8)}}>
    <Button label={unfinished ? 'Finish installation' : 'Add agent'} icon={unfinished ? 'forward' : 'add'} disabled={!form.ready || !connected}
      onPress={() => {setShown(true)}} />
    {unfinished && <Text style={{color: color.secondary, fontSize: scaled(12)}}>Unfinished: {inspection?.package.name ?? proposal.name}</Text>}
    {shown && <Dialog title={pendingSetup ? 'One more step' : installed ? 'Installed' : 'Add an agent'} close={() => setShown(false)}>
      {!proposal ? <>
        <Text style={{color: color.secondary, lineHeight: scaled(22)}}>Choose an agent file. You will see what it adds before anything is installed.</Text>
        {!!catalog.value?.length && <View style={{gap: scaled(8)}}>
          <Text style={{color: color.ink, fontWeight: font.weight.semibold}}>Included with this machine</Text>
          {catalog.value.map(selector => <Button key={selector} label={selector} disabled={busy || !connected || !catalog.connected}
            onPress={() => {void installer.choosePublished(selector)}} />)}
        </View>}
        {!!catalog.error && <Text style={{color: color.danger}}>{catalog.error}</Text>}
        <Button label="Choose file" primary disabled={busy || !connected || !environment.pickBundle} onPress={() => {void installer.choose()}} />
      </> : installed ? <>
        <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(10)}}>
          <Icon name={pendingSetup ? 'pending' : 'done'} size={28} color={color.accent} />
          <Text style={{flex: 1, color: color.ink, fontSize: scaled(16), lineHeight: scaled(23)}}>{pendingSetup
            ? `${listText(titles)} ${titles.length > 1 ? 'need' : 'needs'} a connection before ${titles.length > 1 ? 'they' : 'it'} can work.`
            : titles.length ? `${listText(titles)} ${titles.length > 1 ? 'are' : 'is'} ready.` : 'The library is ready for your agents to use.'}</Text>
        </View>
        <View style={actions}>
          {pendingSetup ? <><Button label="Later" onPress={done} />
            <Button label="Set up now" primary onPress={() => {void installer.discard(); setUp()}} /></>
            : openable.length === 1 ? <><Button label="Done" onPress={done} />
              <Button label={`Open ${openable[0]!.title ?? openable[0]!.name}`} primary disabled={!openable[0]!.available || !connected || busy}
                onPress={() => {setShown(false); void installer.discard(); open(openable[0]!.id)}} /></>
            : <Button label="Done" primary onPress={done} />}
        </View>
      </> : <>
        {!!inspection?.package.description && <Text style={{color: color.ink, fontSize: scaled(16), lineHeight: scaled(23)}}>{inspection.package.description}</Text>}
        {agents.map(([id, agent]) => <View key={id} style={{padding: scaled(12), gap: scaled(12), flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: color.border, borderRadius: radius(12)}}>
          <AgentIcon name={agent.title} icons={agent.icons} />
          <View style={{flex: 1, minWidth: 0, gap: scaled(4)}}>
            <Text style={{color: color.ink, fontSize: scaled(16), fontWeight: font.weight.semibold}}>{agent.title}</Text>
            <Text style={{color: color.secondary, lineHeight: scaled(21)}}>{agent.description}</Text>
          </View>
        </View>)}
        {inspection && !agents.length && <Text style={{color: color.secondary, lineHeight: scaled(22)}}>This is a reusable library. It adds no agents of its own; your agents can use what it provides.</Text>}
        {needsSetup && <View style={{gap: scaled(6)}}>
          <StatusLabel label="Needs setup" />
          <Text style={{color: color.secondary, lineHeight: scaled(22)}}>{inspection.problems.length
            ? 'This file has problems to fix before it can be installed.'
            : 'You can add it now and finish setting it up afterwards.'}</Text>
        </View>}
        {proposal.uncertain && <Text accessibilityRole="alert" style={{color: color.noticeInk, backgroundColor: color.notice, padding: scaled(12)}}>Installation has not been confirmed. Check its status; your choice is saved.</Text>}
        <Text style={{color: color.muted, fontSize: scaled(13), lineHeight: scaled(20)}}>Only install files from people you trust.</Text>
        {/* Identity, problems and connection choices are for diagnosis, not for the ordinary path. */}
        <Details>
          <Text selectable style={{color: color.secondary, fontSize: scaled(12)}}>{inspection ? `Package: ${inspection.package.name} · Version ${inspection.package.version}\n` : ''}File: {proposal.name}{'\n'}Content: {proposal.root}{'\n'}Installation: {proposal.id}</Text>
          {inspection?.problems.map((problem, index) => <Text key={index} selectable style={{color: color.secondary, fontSize: scaled(12)}}>{problem}</Text>)}
          {inspection?.requirements?.map(item => <BundleConnection key={item.name} name={item.name} binding={item.binding} targets={form.targets ?? []}
            disabled={busy || !connected || !!proposal.uncertain} select={binding => {void installer.connection(item.name, binding)}} />)}
        </Details>
        <View style={actions}>
          {proposal.uncertain ? <Button label="Check installation status" primary disabled={busy || !connected} onPress={() => {void installer.refresh().then(refresh)}} /> : <>
            <Button label="Don't install" disabled={busy} onPress={() => {void installer.discard()}} />
            {!!inspection?.problems.length && <Button label="Set up connections" onPress={setUp} />}
            {!!inspection?.problems.length && <Button label="Check again" disabled={busy || !connected} onPress={() => {void installer.refresh()}} />}
            <Button label={busy ? 'Installing…' : 'Install'} primary disabled={busy || !connected || !allowed}
              onPress={() => {void (proposal.review ? installer.confirm() : installer.review().then(() => installer.confirm())).then(refresh)}} />
          </>}
        </View>
      </>}
      {!!form.error && <View accessibilityRole="alert" style={{gap: scaled(5)}}><Text style={{color: color.danger}}>Installation needs attention.</Text>
        <Text selectable style={{color: color.secondary, fontSize: scaled(13)}}>{form.error}</Text>
        {!proposal && <Button label="Try another file" disabled={busy} onPress={() => {void installer.choose()}} />}
      </View>}
    </Dialog>}
  </View>
}

function BundleConnection({name, binding, targets, disabled, select}: {
  name: string; binding: string; targets: Awaited<ReturnType<Api['targets']>>; disabled: boolean; select(binding: string): void
}) {
  const {color, scaled, radius, font} = useStyle(), [search, setSearch] = useState('')
  const target = targets.find(item => item.id === binding)
  const matches = targets.filter(item => [item.id, item.definition.title, item.definition.name, item.definition.description]
    .some(value => value?.toLowerCase().includes(search.trim().toLowerCase())))
  return <View style={{gap: scaled(6), padding: scaled(12), borderWidth: 1, borderColor: color.border, borderRadius: radius(12)}}>
    <Text style={{color: color.ink, fontWeight: font.weight.semibold}}>{name}</Text>
    <Text selectable style={{color: color.secondary}}>{target ? target.definition.title ?? target.definition.name : 'Not connected yet'}</Text>
    <Details label="Choose a connection">
      <TextInput accessibilityLabel={`Search connections for ${name}`} placeholder="Search installed capabilities" placeholderTextColor={color.muted}
        value={search} onChangeText={setSearch} editable={!disabled} style={{color: color.ink, padding: scaled(10), borderWidth: 1, borderColor: color.border, borderRadius: radius(8)}} />
      {matches.slice(0, 20).map(item => <Button key={item.id} label={`${item.definition.title ?? item.definition.name} · ${item.id}`}
        selected={item.id === binding} disabled={disabled} onPress={() => select(item.id)} />)}
      {matches.length > 20 && <Text style={{color: color.secondary}}>Refine the search to see more connections.</Text>}
      {!matches.length && <Text style={{color: color.secondary}}>No matching installed capabilities.</Text>}
      {binding !== name && <Button label="Use authored connection" disabled={disabled} onPress={() => select(name)} />}
    </Details>
  </View>
}

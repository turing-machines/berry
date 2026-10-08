import {useEffect, useMemo, useState, useSyncExternalStore} from 'react'
import {Text, View} from 'react-native'
import type {Api} from '../../../shared/api.ts'
import type {Snapshot} from '../client.ts'
import type {Environment} from '../platform/contracts.ts'
import {BundleInstaller} from '../bundle-installer.ts'
import {useTheme} from '../theme.tsx'
import {Dialog} from '../platform/dialog'
import {Checkbox} from '../platform/checkbox'
import {Button} from './button.tsx'
import {Details, StatusLabel} from './collection.tsx'

export function BundleInstall({api, state, environment, refresh, open, configure}: {
  api: Api; state: Snapshot; environment: Environment; refresh(): Promise<void>; open(id: string): void; configure(required?: readonly string[]): void
}) {
  const {color} = useTheme(), [shown, setShown] = useState(false)
  const installer = useMemo(() => new BundleInstaller(api, environment, state.machineId!, state.generation!), [api, environment, state.machineId, state.generation])
  const form = useSyncExternalStore(installer.subscribe, installer.snapshot)
  useEffect(() => {void installer.load(); return () => installer.close()}, [installer])
  const {proposal, inspection, installed, busy} = form, connected = state.status === 'connected'
  const needsSetup = inspection && (inspection.problems.length > 0 || inspection.permissions.some(item => !item.available))
  const allowed = inspection && !inspection.problems.length && inspection.permissions.every(item => proposal?.permissions.includes(item.id))
  const agents = Object.entries(inspection?.package.agents ?? {})
  return <View style={{gap: 8}}>
    <Button label={proposal && !installed ? 'Finish installation' : 'Install from file'} icon="add-outline" disabled={!form.ready || !connected}
      onPress={() => {setShown(true)}} />
    {proposal && !installed && <Text style={{color: color.secondary, fontSize: 12}}>Unfinished: {inspection?.package.name ?? proposal.name}</Text>}
    {shown && <Dialog title={installed ? 'Installed' : proposal?.review ? 'Confirm installation' : 'Install a bundle'} close={() => setShown(false)}>
      {!proposal ? <>
        <Text style={{color: color.secondary, lineHeight: 22}}>Choose a Berry bundle to add agents or a reusable library. You will review its contents and access before installing.</Text>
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
        {inspection && !agents.length && <Text style={{color: color.secondary, lineHeight: 22}}>This is a reusable library. It adds content for agents to use and does not add an agent to All agents.</Text>}
        {!installed && <>
          <Text style={{color: color.secondary, lineHeight: 22}}>Install only bundles you trust. Package names and descriptions are supplied by their authors.</Text>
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

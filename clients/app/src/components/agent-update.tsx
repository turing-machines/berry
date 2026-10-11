import {useEffect, useRef, useState} from 'react'
import {Text, View} from 'react-native'
import type {Agent, Api, Preparation} from '../../../shared/api.ts'
import {Checkbox} from '../platform/checkbox'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'
import {Details} from '../ui/collection.tsx'

// Preparation and selection stay server-owned. This view holds only the exact
// proposal being reviewed; it never rewrites existing instances or their grants.
export function AgentUpdate({api, agent, connected, updated, launch}: {
  api: Api; agent: Agent; connected: boolean; updated(): Promise<void>; launch?(): void
}) {
  const {color} = useTheme(), selection = agent.selection, label = agent.title ?? agent.name
  const [proposal, setProposal] = useState<{before: Preparation; after: Preparation; version: number}>()
  const [access, setAccess] = useState<{before: Preparation; inspection: Awaited<ReturnType<Api['inspectBundle']>>; permissions: readonly string[]; version: number}>()
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [selected, setSelected] = useState<string>()
  const lifetime = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => {controller.abort(); lifetime.current = undefined}
  }, [])
  if (!selection?.preparation) return null
  const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
    const controller = lifetime.current
    if (!controller || busy) return
    setBusy(true); setError('')
    try {await operation(AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]))}
    catch (reason) {if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Agent update failed')}
    finally {if (!controller.signal.aborted) setBusy(false)}
  }
  const review = () => run(async signal => {
    const before = (await api.preparations(signal)).find(item => item.root === selection.preparation)
    if (!before) throw new Error('The selected preparation is unavailable. Refresh the agent list before trying again.')
    const installed = before.installation
    const after = await api.prepare(installed.package?.$ref ?? installed.composition.$ref, installed.permissions, signal, installed.connections)
    setProposal({before, after, version: selection.version})
  })
  const editAccess = () => run(async signal => {
    const before = (await api.preparations(signal)).find(item => item.root === selection.preparation)
    if (!before) throw new Error('The selected preparation is unavailable. Refresh the agent list before trying again.')
    const installed = before.installation
    const inspection = await api.inspectBundle(installed.package?.$ref ?? installed.composition.$ref, signal, installed.connections)
    setAccess({before, inspection, permissions: installed.permissions, version: selection.version})
  })
  const reviewAccess = () => run(async signal => {
    if (!access) return
    const installed = access.before.installation
    const after = await api.prepare(installed.package?.$ref ?? installed.composition.$ref, access.permissions, signal, installed.connections)
    setProposal({before: access.before, after, version: access.version}); setAccess(undefined)
  })
  const confirm = () => run(async signal => {
    if (!proposal) return
    await api.selectInstallation(selection.id, proposal.version, proposal.after.root, signal)
    setSelected(proposal.after.root); setProposal(undefined)
    await updated()
  })
  const changed = proposal ? [...new Set([...proposal.before.installation.bindings, ...proposal.after.installation.bindings]
    .map(target => target.id))].filter(id => JSON.stringify(proposal.before.installation.bindings.find(target => target.id === id))
      !== JSON.stringify(proposal.after.installation.bindings.find(target => target.id === id))) : []
  const added = proposal?.after.installation.permissions.filter(id => !proposal.before.installation.permissions.includes(id)) ?? []
  const removed = proposal?.before.installation.permissions.filter(id => !proposal.after.installation.permissions.includes(id)) ?? []
  const changedAccess = added.length > 0 || removed.length > 0
  return <View style={{gap: 8}}>
    {access ? <>
      <Text style={{color: color.ink, fontWeight: '600'}}>Permissions for new conversations</Text>
      <Text style={{color: color.secondary}}>Choose which tools and models this agent may use. Existing conversations keep their accepted permissions. Provider usage may incur charges.</Text>
      {access.inspection.permissions.map(item => <View key={item.id} style={{gap: 3}}>
        <Checkbox label={item.title} accessibilityLabel={`Allow ${item.title}`} checked={access.permissions.includes(item.id)} disabled={busy || !item.available}
          change={() => setAccess({...access, permissions: access.permissions.includes(item.id) ? access.permissions.filter(id => id !== item.id) : [...access.permissions, item.id]})} />
        <Details label={`About ${item.title}`}><Text selectable style={{color: color.secondary}}>{item.description}</Text></Details>
      </View>)}
      <View style={{flexDirection:'row',gap:8}}><Button label="Review permission changes" disabled={busy || !connected} onPress={() => {void reviewAccess()}} />
        <Button label="Cancel permission changes" disabled={busy} onPress={() => setAccess(undefined)} /></View>
    </> : proposal ? <>
      <Text style={{color: color.ink, fontWeight: '600'}}>Review updated setup</Text>
      <Text style={{color: color.secondary, lineHeight: 22}}>{changedAccess ? 'Instructions stay the same. These permissions apply to new conversations only.' : "Your agent's instructions and permissions stay the same. This checks its connections without running the agent."}</Text>
      {added.map(id => <Text key={id} style={{color: color.ink}}>Allow: {id}</Text>)}
      {removed.map(id => <Text key={id} style={{color: color.ink}}>Remove access: {id}</Text>)}
      {!proposal.after.available && <Text style={{color: color.danger, lineHeight: 22}}>The new setup is not ready. Check component settings before trying again.</Text>}
      <Text style={{color: color.secondary, lineHeight: 22}}>{changedAccess ? 'After applying, start a New conversation to use this access. Earlier conversations and history stay unchanged.' : 'New conversations use this setup. Existing conversations keep theirs until you update their connections from Agent options. Earlier history stays unchanged.'}</Text>
      <Details>
        <Text selectable style={{color: color.secondary, fontSize: 12}}>Preparation: {proposal.after.root}</Text>
        {changed.map(id => <Text key={id} selectable style={{color: color.secondary, fontSize: 12}}>Changed binding: {id}</Text>)}
        {!!proposal.after.reason && <Text selectable style={{color: color.secondary, fontSize: 12}}>{proposal.after.reason}</Text>}
      </Details>
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
        <Button label={busy ? 'Updating…' : 'Use updated setup'} accessibilityLabel={`Use updated resources for ${label}`} primary disabled={busy || !connected || !proposal.after.available || proposal.after.root === proposal.before.root}
          onPress={() => {void confirm()}} />
        <Button label="Cancel agent update" disabled={busy} onPress={() => setProposal(undefined)} />
      </View>
      {proposal.after.root === proposal.before.root && <Text style={{color: color.secondary}}>This agent is already up to date.</Text>}
    </> : <>
      <View style={{alignItems: 'flex-start'}}><Button label={busy ? 'Checking…' : 'Check for updates'} accessibilityLabel={`Review resource update for ${label}`} icon="refresh-outline" disabled={busy || !connected} onPress={() => {void review()}} /></View>
      <View style={{alignItems: 'flex-start'}}><Button label="Edit permissions" disabled={busy || !connected} onPress={() => {void editAccess()}} /></View>
      {selected === selection.preparation && <>
        <Text style={{color: color.secondary}}>Setup updated. Start a New conversation to use it. Earlier conversations and history are saved.</Text>
        {launch && <Button label="New conversation" accessibilityLabel={`Start updated ${label}`} primary disabled={busy || !connected || !agent.available} onPress={launch} />}
      </>}
    </>}
    {!!error && <View accessibilityRole="alert"><Text style={{color: color.danger}}>The setup could not be updated. Check your components and try again.</Text>
      <Details><Text selectable style={{color: color.secondary}}>{error}</Text></Details></View>}
  </View>
}

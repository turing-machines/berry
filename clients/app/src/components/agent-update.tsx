import {useEffect, useRef, useState} from 'react'
import {Text, View} from 'react-native'
import type {Agent, Api, Preparation} from '../../../shared/api.ts'
import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'

// Preparation and selection stay server-owned. This view holds only the exact
// proposal being reviewed; it never rewrites existing instances or their grants.
export function AgentUpdate({api, agent, connected, updated, launch}: {
  api: Api; agent: Agent; connected: boolean; updated(): Promise<void>; launch?(): void
}) {
  const {color} = useTheme(), selection = agent.selection, label = agent.title ?? agent.name
  const [proposal, setProposal] = useState<{before: Preparation; after: Preparation; version: number}>()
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
    const after = await api.prepare(installed.package?.$ref ?? installed.composition.$ref, installed.permissions, signal)
    setProposal({before, after, version: selection.version})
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
  return <View style={{gap: 8}}>
    {proposal ? <>
      <Text style={{color: color.ink, fontWeight: '600'}}>Review agent resources</Text>
      <Text style={{color: color.secondary}}>The original retained source and permissions are unchanged. This preparation uses the currently applied resources. No agent work has run.</Text>
      <Text selectable style={{color: color.muted, fontSize: 12}}>Preparation: {proposal.after.root}</Text>
      {changed.map(id => <Text key={id} selectable style={{color: color.secondary}}>Changed binding: {id}</Text>)}
      {!!proposal.after.reason && <Text style={{color: color.danger}}>{proposal.after.reason}</Text>}
      <Text style={{color: color.secondary}}>Existing instances keep their original resources and history. After selecting this preparation, start a new instance to use it. Selection does not migrate ongoing work or prove task quality.</Text>
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
        <Button label={`Use updated resources for ${label}`} disabled={busy || !connected || !proposal.after.available || proposal.after.root === proposal.before.root}
          onPress={() => {void confirm()}} />
        <Button label="Cancel agent update" disabled={busy} onPress={() => setProposal(undefined)} />
      </View>
      {proposal.after.root === proposal.before.root && <Text style={{color: color.secondary}}>This agent already uses the current resource contracts.</Text>}
    </> : <>
      <Button label={`Review resource update for ${label}`} icon="refresh-outline" disabled={busy || !connected} onPress={() => {void review()}} />
      {selected === selection.preparation && <>
        <Text style={{color: color.secondary}}>Updated resources selected. Earlier instances and their history are retained.</Text>
        {launch && <Button label={`Start updated ${label}`} disabled={busy || !connected || !agent.available} onPress={launch} />}
      </>}
    </>}
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
  </View>
}

import {useEffect, useRef, useState} from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {ApiError, type Api, type PendingAgent} from '../../../shared/api.ts'
import {pendingAgentSetupStatus, reviewPendingAgent, type PendingSetup} from '../pending-agent-setup.ts'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {Details, StatusLabel} from '../ui/collection.tsx'
import {SettingRow} from '../ui/settings.tsx'

export function PendingAgentSetup({api, pending, connected, updated}: {
  api: Api; pending: PendingAgent; connected: boolean; updated(): Promise<void>
}) {
  const {color, scaled, font} = useStyle()
  const [proposal, setProposal] = useState<PendingSetup>(), [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false), [error, setError] = useState(''), [complete, setComplete] = useState(false)
  const active = useRef(false), sent = useRef(false), lifetime = useRef<AbortController | undefined>(undefined)
  const titles = Object.values(proposal?.inspection.package.agents ?? {}).map(agent => agent.title)
  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller
    return () => {controller.abort(); lifetime.current = undefined}
  }, [])
  const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
    const controller = lifetime.current
    if (!controller || active.current) return
    active.current = true; setBusy(true); setError('')
    try {await operation(AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]))}
    catch (reason) {if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Agent setup needs attention')}
    finally {active.current = false; if (!controller.signal.aborted) setBusy(false)}
  }
  const check = async (held: PendingSetup, signal: AbortSignal) => {
    const status = await pendingAgentSetupStatus(api, held, signal)
    signal.throwIfAborted()
    if (status === 'pending') {setError('The machine has not confirmed this setup. Check its status again.'); return}
    setUncertain(false)
    if (status === 'selected') setComplete(true)
    else {setProposal(undefined); sent.current = false; setError('The selection changed. Refresh the agent list to review its current setup.')}
    await updated()
  }
  const review = () => run(async signal => {
    if (sent.current) return
    const next = await reviewPendingAgent(api, pending, signal)
    signal.throwIfAborted(); setProposal(next)
  })
  const confirm = () => run(async signal => {
    if (!proposal?.prepared || !proposal.review || sent.current) return
    sent.current = true; setUncertain(true)
    try {await api.applyInstallation(proposal.selection.id, proposal.selection.version, proposal.prepared.root, proposal.review.review, signal)}
    catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) {
        signal.throwIfAborted()
        sent.current = false; setUncertain(false); setProposal(undefined)
        setError('The machine rejected this review because its setup changed. Review the current setup before confirming again.')
        await updated(); return
      }
      // Even when the acknowledgement is lost, status inspection cannot select
      // another package, repeat the write or widen the reviewed preparation.
      if (!signal.aborted) {await check(proposal, signal); return}
      throw reason
    }
    await check(proposal, signal)
  })
  return <View style={{gap: scaled(12)}}>
    {complete ? <StatusLabel label="Setup ready" /> : proposal ? <>
      <Text style={{color: color.ink, fontWeight: font.weight.semibold}}>Review required access</Text>
      <Text style={{color: color.secondary, lineHeight: scaled(22)}}>Allow {titles.length ? titles.join(', ') : pending.title} to use the connections below? Confirming makes {titles.length > 1 ? 'these configured agents' : 'this configured agent'} available. It does not start an agent.</Text>
      {titles.length > 1 && <Text style={{color: color.secondary, lineHeight: scaled(22)}}>These agents are installed together. This access review applies to the whole bundle.</Text>}
      {proposal.inspection.permissions.filter(item => !item.optional).map(item => <SettingRow key={item.id} label={item.title === item.id
          ? item.id.split('.').at(-1)!.replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase()) : item.title} description={item.description}>
        {!item.available && <StatusLabel label="Needs setup" attention />}
        <Details><Text selectable style={{color: color.secondary, fontSize: scaled(12)}}>{item.id}{item.reason ? `\n${item.reason}` : ''}</Text></Details>
      </SettingRow>)}
      {proposal.inspection.problems.map((problem, index) => <Text key={index} selectable style={{color: color.danger, lineHeight: scaled(21)}}>{problem}</Text>)}
      {!!proposal.prepared?.reason && <Text selectable style={{color: color.danger}}>{proposal.prepared.reason}</Text>}
      {!proposal.review && <Text style={{color: color.secondary, lineHeight: scaled(22)}}>Finish the required connection setup before confirming this agent.</Text>}
      {uncertain && <Text accessibilityRole="alert" style={{color: color.noticeInk, backgroundColor: color.notice, padding: scaled(12)}}>Confirmation has not been acknowledged. Check the machine’s current selection; this confirmation will not be sent again.</Text>}
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(8)}}>
        {uncertain ? <Button label="Check setup status" primary disabled={busy || !connected} onPress={() => {void run(signal => check(proposal, signal))}} />
          : <Button label={busy ? 'Confirming…' : 'Confirm setup'} accessibilityLabel={`Confirm setup for ${pending.title}`} primary disabled={busy || !connected || !proposal.review} onPress={() => {void confirm()}} />}
        <Button label="Cancel setup review" disabled={busy || uncertain} onPress={() => {setProposal(undefined); setError('')}} />
      </View>
    </> : <View style={{alignItems: 'flex-start'}}><Button label={busy ? 'Checking…' : 'Review setup'} accessibilityLabel={`Review required access for ${pending.title}`} primary disabled={busy || !connected} onPress={() => {void review()}} /></View>}
    {!!error && <Text accessibilityRole="alert" selectable style={{color: color.danger, lineHeight: scaled(21)}}>{error}</Text>}
  </View>
}

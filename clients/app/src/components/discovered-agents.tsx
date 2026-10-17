import {useEffect, useRef, useState} from 'react'
import {ActivityIndicator, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {Api} from '../../../shared/api.ts'
import type {Snapshot} from '../client.ts'
import {readHarnesses, readHarnessReview, type HarnessCandidateView, type HarnessChange, type HarnessReview} from '../../../../server/harnesses.ts'
import {useResource} from '../resource.ts'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {Icon} from '../ui/icon.tsx'
import {Details, StatusLabel} from '../ui/collection.tsx'
import {AgentIcon} from './agent-icon.tsx'

// Plain words for each change the machine reports. A change that needs the
// person is explained with what stays as it is until they confirm; the others
// are already in effect and appear only as a quiet line on the agent.
const when = (at: number) => new Date(at).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})
function changeSummary(change: HarnessChange, title: string): string {
  return change.kind === 'moved' ? `${title} now starts from a different installation`
    : change.kind === 'setup' ? `Berry has a newer setup for ${title}`
    : change.kind === 'updated' ? `Updated on this computer · ${when(change.at)}` : `Berry updated how it connects to ${title}`
}
function changeText(change: HarnessChange, title: string): string {
  if (change.kind === 'moved') return `The ${title} command on this computer now starts a different installation.`
  if (change.kind === 'updated') return `${title} was updated on this computer on ${when(change.at)}. Berry uses the new version automatically.`
  if (change.kind === 'connection') return `Berry updated how it connects to ${title}.`
  return change.access.length ? `Berry has a newer conversation setup for ${title}. It also needs: ${change.access.map(item => item.title).join(', ')}.`
    : `Berry has a newer conversation setup for ${title}.`
}
function untilConfirmed(change: HarnessChange, title: string): string | undefined {
  return change.kind === 'moved' ? `Until you confirm, Berry does not start ${title} from the new installation.`
    : change.kind === 'setup' ? `Until you confirm, ${title} keeps its current setup.` : undefined
}
const reviewed = (changes: readonly HarnessChange[] | undefined) => changes?.filter(change => change.review) ?? []
// One reason in plain words; a moved installation also names both files.
function ChangeReason({change, title}: {change: HarnessChange; title: string}) {
  const {color, scaled} = useStyle()
  return <View style={{flex: 1, gap: scaled(4)}}>
    <Text style={{color: color.ink, lineHeight: scaled(22)}}>{changeText(change, title)}</Text>
    {change.kind === 'moved' && <>
      <Text selectable style={{color: color.secondary, fontSize: scaled(13), lineHeight: scaled(19)}}>Before: {change.from}</Text>
      <Text selectable style={{color: color.secondary, fontSize: scaled(13), lineHeight: scaled(19)}}>Now: {change.to}</Text>
    </>}
  </View>
}

// Agents found on this computer. Without `agent`, the ones the person can still
// add or update; with it, the one installed as that agent, managed from its page.
export function DiscoveredAgents({api, state, search = '', refresh, open, apply, agent}: {
  api: Api; state: Snapshot; search?: string; refresh(): Promise<void>; open(id: string): Promise<void>; apply?(id?: string): Promise<void>; agent?: string
}) {
  const {color, scaled, font, radius} = useStyle(), supported = state.resources?.includes('harnesses') === true
  const snapshot = useResource(api, 'harnesses', supported, readHarnesses)
  const [review, setReview] = useState<HarnessReview>(), [added, setAdded] = useState<string>()
  const [busy, setBusy] = useState<string>(), [error, setError] = useState('')
  const [applying, setApplying] = useState(false)
  const current = useRef<AbortController | undefined>(undefined)
  // A review opens where the person tapped, often below the fold; it comes
  // fully into view with its action, never under the navigation bar.
  const card = useRef<View>(null)
  useEffect(() => {
    if (review) (card.current as unknown as {scrollIntoView?: (options: object) => void} | null)?.scrollIntoView?.({block: 'nearest', behavior: 'smooth'})
  }, [review?.candidate])
  useEffect(() => {
    setBusy(undefined); setApplying(false); setReview(undefined); setAdded(undefined); setError('')
    return () => {current.current?.abort(); current.current = undefined}
  }, [api])
  const run = (candidate: string, operation: (signal: AbortSignal) => Promise<void>) => {
    if (current.current) return
    const controller = new AbortController(); current.current = controller
    setBusy(candidate); setError('')
    void operation(controller.signal).catch(error => {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'The connection could not be completed')
    }).finally(() => {
      if (current.current === controller) {current.current = undefined; if (!controller.signal.aborted) {setBusy(undefined); setApplying(false)}}
    })
  }
  if (!supported) return null
  const connected = snapshot.connected && state.status === 'connected' && !state.resetting && !state.launching
  const candidates = snapshot.value?.candidates.filter(item => !item.pending && (agent ? item.installed === agent : !item.installed || reviewed(item.changes).length > 0)
    && (item.title + ' ' + item.location).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) ?? []
  const pending = snapshot.value?.candidates.filter(item => item.installed && item.pending && (!agent || item.installed === agent)) ?? []
  const updating = review?.operation === 'update', reasons = reviewed(review?.changes)
  const activate = async (id?: string) => {setApplying(true); await apply?.(id)}
  // One tap adds a found agent with its standard access and opens it; Berry
  // keeps adding until the conversation is open. The saved state appears only
  // when the person has something left to do.
  const add = (item: HarnessCandidateView) => run(item.id, async signal => {
    const value = readHarnessReview(await api.resource('harnesses', signal, {action: 'review', candidate: item.id}))
    const receipt = await api.resource('harnesses', signal, {action: 'add', candidate: item.id, review: value.review}) as {agent?: unknown; application?: unknown}
    if (typeof receipt.agent !== 'string') throw new Error('The installation receipt was not recognized. Refresh the list to inspect the saved state.')
    signal.throwIfAborted()
    const ready = receipt.application === 'new-instances'
    try {if (ready) {await refresh(); await open(receipt.agent)} else if (apply) await activate(receipt.agent)}
    finally {if (!signal.aborted) {setReview(value); setAdded(receipt.agent)}}
    if (!ready && !apply) await refresh()
  })
  // The machine looks again by itself whenever this list is read. The section
  // appears only once it has found something to add; searching, partial scans
  // and empty results are the machine's business, not the person's.
  if (!review && !candidates.length && !pending.length && !error) return null
  return <View testID="discovered-agents" style={{gap: scaled(14), ...(agent ? {} : {paddingBottom: scaled(20), borderBottomWidth: 1, borderColor: color.border})}}>
    {!agent && <View style={{gap: scaled(5)}}>
      <Text accessibilityRole="header" style={{fontSize: scaled(19), fontWeight: font.weight.semibold, color: color.ink}}>Available on your computer</Text>
      <Text style={{color: color.secondary, lineHeight: scaled(21)}}>Add agents you already use, with their existing sign-in.</Text>
    </View>}
    {review ? <View ref={card} style={{padding: scaled(20), gap: scaled(14), borderRadius: radius(18), borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(12)}}><AgentIcon name={review.title} icons={snapshot.value?.candidates.find(item => item.id === review.candidate)?.icons} />
        <View style={{flex: 1, gap: scaled(4)}}><Text style={{color: color.ink, fontSize: scaled(18), fontWeight: font.weight.semibold}}>{added ? `${review.title} saved` : reasons.length ? `Update ${review.title}` : `${review.title} access`}</Text></View>
      </View>
      {added || reasons.length !== 1 ? <Text style={{color: color.secondary, lineHeight: scaled(22)}}>{added
        ? review.application === 'new-instances' ? 'Your agent is ready. Open its conversation to get started.'
          : 'Your agent is saved. Apply the change to open its conversation. This restarts the machine and interrupts active connections; saved work and history are kept.'
        : reasons.length ? 'This update has several parts:' : 'Choose which Berry tools this agent can use. Your conversations and history stay as they are.'}</Text>
        : <View testID="agent-update-reason"><ChangeReason change={reasons[0]!} title={review.title} /></View>}
      {!added && reasons.length > 1 && <View testID="agent-update-reasons" style={{gap: scaled(6)}}>{reasons.map(change => <View key={change.kind} style={{flexDirection: 'row', gap: scaled(8)}}>
        <Text style={{color: color.secondary, lineHeight: scaled(22)}}>•</Text><ChangeReason change={change} title={review.title} />
      </View>)}</View>}
      {!added && reasons.flatMap(change => untilConfirmed(change, review.title) ?? []).map(text => <Text key={text} style={{color: color.secondary, lineHeight: scaled(21)}}>{text}</Text>)}
      {!added && review.tools && <Details label={`Berry tools${review.access?.length ? ' · ' + review.access.length + ' selected' : ''}`}>
        <View style={{gap: scaled(10)}}>
          <Text style={{color: color.secondary, lineHeight: scaled(21)}}>Choose which tools this agent can use, including services already connected to Berry. Each service keeps its own sign-in. Access is saved when you confirm below.</Text>
          {review.tools.length ? review.tools.map(tool => <View key={tool.id} style={{gap: scaled(4)}}>
            <Button label={tool.title} selected={review.access?.includes(tool.id) === true} disabled={!!busy || !connected}
              icon={review.access?.includes(tool.id) ? 'checked' : 'unchecked'}
              onPress={() => run(review.candidate, async signal => {
                const access = review.access?.includes(tool.id) ? review.access.filter(id => id !== tool.id) : [...review.access ?? [], tool.id]
                setReview(readHarnessReview(await api.resource('harnesses', signal, {action: 'review-update', candidate: review.candidate, access})))
              })} />
            <Text style={{color: color.secondary, lineHeight: scaled(20)}}>{tool.description}</Text>
          </View>) : <Text style={{color: color.secondary}}>No additional tools are available. You can allow tools in Settings → Components → Agent access.</Text>}
        </View>
      </Details>}
      {!!apply && review.application === 'next-host-open' && <Text style={{color: color.secondary, lineHeight: scaled(21)}}>{updating
        ? `${reasons.length ? 'Confirming saves this update and reconnects' : 'Saving reconnects'} the machine, which interrupts work in progress. Your conversations, history and drafts stay here; continue in the same chats when it finishes.`
        : 'Berry will reopen the machine and take you straight to this agent. Active connections will be interrupted; saved conversations are kept.'}</Text>}
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(8)}}>
        {added ? review.application === 'new-instances' ? <Button label="Open conversation" primary icon="forward" disabled={!!busy || !connected} onPress={() => {void open(added)}} />
          : apply ? <Button label={applying ? 'Applying update…' : 'Apply and open'} primary icon="forward" disabled={!!busy || !connected} onPress={() => run(review.candidate, async () => {await activate(added)})} />
          : <Text style={{color: color.secondary}}>Reopen this machine on its host to activate the agent.</Text>
          : <Button label={busy ? 'Saving update…' : !reasons.length ? 'Save access' : reasons.some(change => change.kind === 'moved') ? 'Use the new version' : 'Use the new setup'}
            accessibilityLabel={`${reasons.length ? 'Update' : 'Save access for'} ${review.title}`} primary icon="refresh" disabled={!!busy || !connected} onPress={() => run(review.candidate, async signal => {
            const receipt = await api.resource('harnesses', signal, {action: 'update', candidate: review.candidate, review: review.review,
              ...(review.access ? {access: review.access} : {})}) as {agent?: unknown}
            if (typeof receipt.agent !== 'string') throw new Error('The installation receipt was not recognized. Refresh the list to inspect the saved state.')
            signal.throwIfAborted(); setAdded(receipt.agent)
            if (apply) await activate()
            else await refresh()
          })} />}
        <Button label={added ? 'Done' : 'Cancel'} disabled={!!busy} onPress={() => {setReview(undefined); setAdded(undefined); setError('')}} />
      </View>
      {applying && <View accessibilityLiveRegion="polite" style={{flexDirection: 'row', alignItems: 'center', gap: scaled(8)}}>
        <ActivityIndicator color={color.muted} size="small" /><Text style={{color: color.secondary}}>Applying your update and reconnecting. Your conversations are saved.</Text>
      </View>}
    </View> : <>
      {candidates.map(item => {
        const needed = reviewed(item.changes), quiet = agent ? item.changes?.filter(change => !change.review) ?? [] : []
        return <View key={item.id} testID={`discovered-agent-${item.id}`} style={{padding: scaled(18), gap: scaled(12), borderRadius: radius(16),
        borderWidth: 1, borderColor: color.border, backgroundColor: color.surface, flexDirection: 'row', alignItems: 'center'}}>
        <AgentIcon name={item.title} icons={item.icons} /><View style={{flex: 1, gap: scaled(5)}}>
          <Text style={{color: color.ink, fontSize: scaled(17), fontWeight: font.weight.semibold}}>{item.title}</Text>
          <Text style={{color: color.secondary, lineHeight: scaled(20)}}>{item.description}</Text>
          {!!item.installed && needed.length > 0 && <View style={{gap: scaled(3)}}>
            <StatusLabel label="Update available" attention />
            <Text testID={`agent-update-summary-${item.id}`} style={{color: color.ink, fontSize: scaled(13), lineHeight: scaled(19)}}>{changeSummary(needed[0]!, item.title)}{needed.length > 1 ? ` · ${needed.length - 1} more` : ''}</Text>
          </View>}
          {quiet.map(change => <View key={change.kind} testID={`agent-change-${change.kind}`} style={{flexDirection: 'row', alignItems: 'center', gap: scaled(6)}}>
            <Icon name="history" size={13} color={color.muted} /><Text style={{flex: 1, color: color.secondary, fontSize: scaled(13), lineHeight: scaled(19)}}>{changeSummary(change, item.title)}</Text>
          </View>)}
        </View>
        {busy === item.id && !item.installed && <ActivityIndicator color={color.muted} size="small" />}
        <Button label={item.installed ? needed.length ? 'Review and use the new version' : 'Manage access' : busy === item.id ? 'Adding…' : 'Add'}
          accessibilityLabel={`${item.installed ? needed.length ? 'Review update for' : 'Manage access for' : 'Add'} ${item.title} from ${item.location}`}
          icon={item.installed ? needed.length ? 'refresh' : 'settings' : 'add'} disabled={!!busy || !connected}
          onPress={() => item.installed ? run(item.id, async signal => {
            const value = readHarnessReview(await api.resource('harnesses', signal, {action: 'review-update', candidate: item.id}))
            signal.throwIfAborted(); setReview(value); setAdded(undefined)
          }) : add(item)} />
      </View>})}
      {pending.map(item => <View key={item.id} style={{gap: scaled(8), padding: scaled(18), borderRadius: radius(16), backgroundColor: color.surface}}>
        <Text style={{color: color.ink, fontWeight: font.weight.semibold}}>{item.title}</Text>
        <StatusLabel label="Saved · ready to apply" attention />
        {apply && <Button label={applying ? 'Applying update…' : `Apply saved connection for ${item.title}`} disabled={!!busy || !connected} onPress={() => run(item.id, async () => {await activate()})} />}
      </View>)}
    </>}
    {!!error && <View accessibilityRole="alert" style={{gap: scaled(6)}}><Text style={{color: color.danger}}>This change could not be completed. Open Agents again to check what was saved before trying again.</Text>
      <Details label="Details"><Text selectable style={{color: color.secondary}}>{error}</Text></Details></View>}
  </View>
}

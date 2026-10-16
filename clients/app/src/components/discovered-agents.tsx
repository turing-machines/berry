import {useEffect, useRef, useState} from 'react'
import {ActivityIndicator, Text, View} from 'react-native'
import type {Api} from '../../../shared/api.ts'
import type {Snapshot} from '../client.ts'
import {readHarnesses, readHarnessReview, type HarnessCandidateView, type HarnessReview} from '../../../../server/harnesses.ts'
import {useResource} from '../resource.ts'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'
import {Details, StatusLabel} from '../ui/collection.tsx'
import {AgentIcon} from './agent-icon.tsx'

// Agents found on this computer. Without `agent`, the ones the person can still
// add or update; with it, the one installed as that agent, managed from its page.
export function DiscoveredAgents({api, state, search = '', refresh, open, apply, agent}: {
  api: Api; state: Snapshot; search?: string; refresh(): Promise<void>; open(id: string): Promise<void>; apply?(id?: string): Promise<void>; agent?: string
}) {
  const {color} = useTheme(), supported = state.resources?.includes('harnesses') === true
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
  const candidates = snapshot.value?.candidates.filter(item => !item.pending && (agent ? item.installed === agent : !item.installed || item.changed)
    && (item.title + ' ' + item.location).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) ?? []
  const pending = snapshot.value?.candidates.filter(item => item.installed && item.pending && (!agent || item.installed === agent)) ?? []
  // Where an agent lives matters only when the same agent is found twice.
  const place = (item: Pick<HarnessCandidateView, 'title' | 'location'>) =>
    (snapshot.value?.candidates.filter(other => other.title === item.title).length ?? 0) > 1 ? item.location : undefined
  const updating = review?.operation === 'update'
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
  return <View testID="discovered-agents" style={{gap: 14, ...(agent ? {} : {paddingBottom: 20, borderBottomWidth: 1, borderColor: color.border})}}>
    {!agent && <View style={{gap: 5}}>
      <Text accessibilityRole="header" style={{fontSize: 19, fontWeight: '600', color: color.ink}}>Available on your computer</Text>
      <Text style={{color: color.secondary, lineHeight: 21}}>Add agents you already use, with their existing sign-in.</Text>
    </View>}
    {review ? <View ref={card} style={{padding: 20, gap: 14, borderRadius: 18, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 12}}><AgentIcon name={review.title} icons={snapshot.value?.candidates.find(item => item.id === review.candidate)?.icons} />
        <View style={{flex: 1, gap: 4}}><Text style={{color: color.ink, fontSize: 18, fontWeight: '600'}}>{added ? `${review.title} saved` : `Update ${review.title}`}</Text>
          {!!place(review) && <Text style={{color: color.secondary}}>{review.location}</Text>}</View>
      </View>
      <Text style={{color: color.secondary, lineHeight: 22}}>{added
        ? review.application === 'new-instances' ? 'Your agent is ready. Open its conversation to get started.'
          : 'Your agent is saved. Apply the change to open its conversation. This restarts the machine and interrupts active connections; saved work and history are kept.'
        : 'This update changes how Berry works with this agent. Your conversations and history stay as they are.'}</Text>
      {!added && review.tools && <Details label={`Berry tools${review.access?.length ? ' · ' + review.access.length + ' selected' : ''}`}>
        <View style={{gap: 10}}>
          <Text style={{color: color.secondary, lineHeight: 21}}>Choose which tools this agent can use, including services already connected to Berry. Each service keeps its own sign-in. Access is saved when you confirm below.</Text>
          {review.tools.length ? review.tools.map(tool => <View key={tool.id} style={{gap: 4}}>
            <Button label={tool.title} selected={review.access?.includes(tool.id) === true} disabled={!!busy || !connected}
              icon={review.access?.includes(tool.id) ? 'checkbox-outline' : 'square-outline'}
              onPress={() => run(review.candidate, async signal => {
                const access = review.access?.includes(tool.id) ? review.access.filter(id => id !== tool.id) : [...review.access ?? [], tool.id]
                setReview(readHarnessReview(await api.resource('harnesses', signal, {action: 'review-update', candidate: review.candidate, access})))
              })} />
            <Text style={{color: color.secondary, lineHeight: 20}}>{tool.description}</Text>
          </View>) : <Text style={{color: color.secondary}}>No additional tools are available. You can allow tools in Settings → Components → Agent access.</Text>}
        </View>
      </Details>}
      {!!apply && review.application === 'next-host-open' && <Text style={{color: color.secondary, lineHeight: 21}}>{updating
        ? 'Applying this update reconnects the machine. Your existing conversations, history and drafts stay here; continue in the same chats when it finishes.'
        : 'Berry will reopen the machine and take you straight to this agent. Active connections will be interrupted; saved conversations are kept.'}</Text>}
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
        {added ? review.application === 'new-instances' ? <Button label="Open conversation" primary icon="arrow-forward" disabled={!!busy || !connected} onPress={() => {void open(added)}} />
          : apply ? <Button label={applying ? 'Applying update…' : 'Apply and open'} primary icon="arrow-forward" disabled={!!busy || !connected} onPress={() => run(review.candidate, async () => {await activate(added)})} />
          : <Text style={{color: color.secondary}}>Reopen this machine on its host to activate the agent.</Text>
          : <Button label={busy ? 'Saving update…' : `Update connection for ${review.title}`} primary icon="refresh-outline" disabled={!!busy || !connected} onPress={() => run(review.candidate, async signal => {
            const receipt = await api.resource('harnesses', signal, {action: 'update', candidate: review.candidate, review: review.review,
              ...(review.access ? {access: review.access} : {})}) as {agent?: unknown}
            if (typeof receipt.agent !== 'string') throw new Error('The installation receipt was not recognized. Refresh the list to inspect the saved state.')
            signal.throwIfAborted(); setAdded(receipt.agent)
            if (apply) await activate()
            else await refresh()
          })} />}
        <Button label={added ? 'Done' : 'Cancel'} disabled={!!busy} onPress={() => {setReview(undefined); setAdded(undefined); setError('')}} />
      </View>
      {applying && <View accessibilityLiveRegion="polite" style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
        <ActivityIndicator color={color.muted} size="small" /><Text style={{color: color.secondary}}>Applying your update and reconnecting. Your conversations are saved.</Text>
      </View>}
    </View> : <>
      {candidates.map(item => <View key={item.id} testID={`discovered-agent-${item.id}`} style={{padding: 18, gap: 12, borderRadius: 16,
        borderWidth: 1, borderColor: color.border, backgroundColor: color.surface, flexDirection: 'row', alignItems: 'center'}}>
        <AgentIcon name={item.title} icons={item.icons} /><View style={{flex: 1, gap: 5}}>
          <Text style={{color: color.ink, fontSize: 17, fontWeight: '600'}}>{item.title}</Text>
          {!!place(item) && <Text style={{color: color.secondary}}>{item.location}</Text>}
          {!!item.installed && item.changed && <StatusLabel label="Update available" attention />}
        </View>
        {busy === item.id && !item.installed && <ActivityIndicator color={color.muted} size="small" />}
        <Button label={item.installed ? item.changed ? 'Review update' : 'Manage access' : busy === item.id ? 'Adding…' : 'Add'}
          accessibilityLabel={`${item.installed ? item.changed ? 'Review update for' : 'Manage access for' : 'Add'} ${item.title} from ${item.location}`}
          icon={item.installed ? 'settings-outline' : 'add-outline'} disabled={!!busy || !connected}
          onPress={() => item.installed ? run(item.id, async signal => {
            const value = readHarnessReview(await api.resource('harnesses', signal, {action: 'review-update', candidate: item.id}))
            signal.throwIfAborted(); setReview(value); setAdded(undefined)
          }) : add(item)} />
      </View>)}
      {pending.map(item => <View key={item.id} style={{gap: 8, padding: 18, borderRadius: 16, backgroundColor: color.surface}}>
        <Text style={{color: color.ink, fontWeight: '600'}}>{item.title}</Text>
        <StatusLabel label="Saved · ready to apply" attention />
        {apply && <Button label={applying ? 'Applying update…' : `Apply saved connection for ${item.title}`} disabled={!!busy || !connected} onPress={() => run(item.id, async () => {await activate()})} />}
      </View>)}
    </>}
    {!!error && <View accessibilityRole="alert" style={{gap: 6}}><Text style={{color: color.danger}}>This change could not be completed. Open Agents again to check what was saved before trying again.</Text>
      <Details label="Details"><Text selectable style={{color: color.secondary}}>{error}</Text></Details></View>}
  </View>
}

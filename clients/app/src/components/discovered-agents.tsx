import {useEffect, useRef, useState} from 'react'
import {ActivityIndicator, Text, View} from 'react-native'
import type {Api} from '../../../shared/api.ts'
import type {Snapshot} from '../client.ts'
import {readHarnesses, readHarnessReview, type HarnessReview} from '../../../../server/harnesses.ts'
import {useResource} from '../resource.ts'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'
import {Details, StatusLabel} from '../ui/collection.tsx'
import {AgentIcon} from './agent-icon.tsx'

export function DiscoveredAgents({api, state, search, refresh, open, apply}: {
  api: Api; state: Snapshot; search: string; refresh(): Promise<void>; open(id: string): void; apply?(id?: string): Promise<void>
}) {
  const {color} = useTheme(), supported = state.resources?.includes('harnesses') === true
  const snapshot = useResource(api, 'harnesses', supported, readHarnesses)
  const [review, setReview] = useState<HarnessReview>(), [added, setAdded] = useState<string>()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [applying, setApplying] = useState(false)
  const current = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    setBusy(false); setApplying(false); setReview(undefined); setAdded(undefined); setError('')
    return () => {current.current?.abort(); current.current = undefined}
  }, [api])
  const run = (operation: (signal: AbortSignal) => Promise<void>) => {
    if (current.current) return
    const controller = new AbortController(); current.current = controller
    setBusy(true); setError('')
    void operation(controller.signal).catch(error => {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'The connection could not be completed')
    }).finally(() => {
      if (current.current === controller) {current.current = undefined; if (!controller.signal.aborted) {setBusy(false); setApplying(false)}}
    })
  }
  if (!supported) return null
  const connected = snapshot.connected && state.status === 'connected' && !state.resetting && !state.launching
  const candidates = snapshot.value?.candidates.filter(item => !item.pending
    && (item.title + ' ' + item.location).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) ?? []
  const pending = snapshot.value?.candidates.filter(item => item.installed && item.pending) ?? []
  const updating = review?.operation === 'update'
  const activate = async (id?: string) => {setApplying(true); await apply?.(id)}
  return <View testID="discovered-agents" style={{gap: 14, paddingTop: 20, borderTopWidth: 1, borderColor: color.border}}>
    <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12}}>
      <View style={{flex: 1, gap: 5}}>
        <Text accessibilityRole="header" style={{fontSize: 19, fontWeight: '600', color: color.ink}}>Available on your computer</Text>
        <Text style={{color: color.secondary, lineHeight: 21}}>Add agents you already use, with their existing sign-in.</Text>
      </View>
      <Button label="Refresh available agents" icon="refresh-outline" compact disabled={busy || !connected || !!snapshot.value?.scanning}
        onPress={() => run(async signal => {await api.resource('harnesses', signal, {action: 'refresh'})})} />
    </View>
    {snapshot.value?.scanning && <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
      <ActivityIndicator size="small" color={color.muted} /><Text style={{color: color.secondary}}>Looking for installed agents…</Text>
    </View>}
    {review ? <View style={{padding: 20, gap: 14, borderRadius: 18, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 12}}><AgentIcon name={review.title} />
        <View style={{flex: 1, gap: 4}}><Text style={{color: color.ink, fontSize: 18, fontWeight: '600'}}>{added ? `${review.title} saved` : `${updating ? 'Update' : 'Add'} ${review.title}`}</Text>
          <Text style={{color: color.secondary}}>{review.location}</Text></View>
      </View>
      <Text style={{color: color.secondary, lineHeight: 22}}>{updating
        ? 'Review this agent’s setup and permissions. Permissions apply to every existing and future instance; accepted work and earlier history stay unchanged.'
        : added
        ? review.application === 'new-instances' ? 'Your agent is ready. Open its conversation to get started.'
          : 'Your agent is saved. Apply the change to open its conversation. This restarts the machine and interrupts active connections; saved work and history are kept.'
        : `${review.title} will use its existing sign-in, settings and tools. You can chat here and answer permission requests. Removing it from Berry keeps its original installation and data.`}</Text>
      {!added && <View style={{gap: 5}}><Text style={{color: color.ink, fontWeight: '600'}}>Working folder</Text>
        <Text selectable style={{color: color.secondary, lineHeight: 21}}>{review.workspace}</Text>
        <Text style={{color: color.secondary, lineHeight: 21}}>Its native tools keep the access allowed by your system and its settings.</Text>
        {review.permissions.includes("machine.ui.publish") && <Text style={{color: color.secondary, lineHeight: 21}}>In Berry, it can display interactive forms, receive your submissions in this conversation and save data belonging to this agent instance.</Text>}
      </View>}
      {!added && review.tools && <Details label={`Berry tools${review.access?.length ? ' · ' + review.access.length + ' selected' : ''}`}>
        <View style={{gap: 10}}>
          <Text style={{color: color.secondary, lineHeight: 21}}>Choose which tools this agent can use, including services already connected to Berry. Each service keeps its own sign-in. Access is saved when you confirm below.</Text>
          {review.tools.length ? review.tools.map(tool => <View key={tool.id} style={{gap: 4}}>
            <Button label={tool.title} selected={review.access?.includes(tool.id) === true} disabled={busy || !connected}
              icon={review.access?.includes(tool.id) ? 'checkbox-outline' : 'square-outline'}
              onPress={() => run(async signal => {
                const access = review.access?.includes(tool.id) ? review.access.filter(id => id !== tool.id) : [...review.access ?? [], tool.id]
                setReview(readHarnessReview(await api.resource('harnesses', signal, {action: updating ? 'review-update' : 'review', candidate: review.candidate, access})))
              })} />
            <Text style={{color: color.secondary, lineHeight: 20}}>{tool.description}</Text>
          </View>) : <Text style={{color: color.secondary}}>No additional tools are available. You can allow tools in Settings → Components → Agent access.</Text>}
        </View>
      </Details>}
      {!!apply && review.application === 'next-host-open' && <Text style={{color: color.secondary, lineHeight: 21}}>{updating
        ? 'Applying this update reconnects the machine. Your existing conversations, history and drafts stay here; continue in the same chats when it finishes.'
        : 'Berry will reopen the machine and take you straight to this agent. Active connections will be interrupted; saved conversations are kept.'}</Text>}
      <Details label="Connection details"><Text selectable style={{color: color.secondary}}>{review.path}</Text></Details>
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
        {added ? review.application === 'new-instances' ? <Button label="Open conversation" primary icon="arrow-forward" disabled={busy || !connected} onPress={() => open(added)} />
          : apply ? <Button label={applying ? 'Applying update…' : updating ? 'Apply update' : 'Apply and open'} primary icon="arrow-forward" disabled={busy || !connected} onPress={() => run(async () => {await activate(updating ? undefined : added)})} />
          : <Text style={{color: color.secondary}}>Reopen this machine on its host to activate the agent.</Text>
          : <Button label={busy ? updating ? 'Saving update…' : 'Adding…' : `${updating ? 'Update connection for' : 'Add and open'} ${review.title}`} primary icon={updating ? 'refresh-outline' : 'add-outline'} disabled={busy || !connected} onPress={() => run(async signal => {
            const receipt = await api.resource('harnesses', signal, {action: updating ? 'update' : 'add', candidate: review.candidate, review: review.review,
              ...(review.access ? {access: review.access} : {})}) as {agent?: unknown; application?: unknown}
            if (typeof receipt.agent !== 'string') throw new Error('The installation receipt was not recognized. Refresh the list to inspect the saved state.')
            signal.throwIfAborted(); setAdded(receipt.agent)
            if (receipt.application === 'new-instances') {await refresh(); open(receipt.agent)}
            else if (apply) await activate(updating ? undefined : receipt.agent)
            else await refresh()
          })} />}
        <Button label={added ? 'Done' : 'Cancel'} disabled={busy} onPress={() => {setReview(undefined); setAdded(undefined); setError('')}} />
      </View>
      {applying && <View accessibilityLiveRegion="polite" style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
        <ActivityIndicator color={color.muted} size="small" /><Text style={{color: color.secondary}}>Applying your update and reconnecting. Your conversations are saved.</Text>
      </View>}
    </View> : <>
      {candidates.map(item => <View key={item.id} testID={`discovered-agent-${item.id}`} style={{padding: 18, gap: 12, borderRadius: 16,
        borderWidth: 1, borderColor: color.border, backgroundColor: color.surface, flexDirection: 'row', alignItems: 'center'}}>
        <AgentIcon name={item.title} /><View style={{flex: 1, gap: 5}}>
          <Text style={{color: color.ink, fontSize: 17, fontWeight: '600'}}>{item.title}</Text>
          <Text style={{color: color.secondary}}>{item.location}</Text>
          {!!item.installed && item.changed && <StatusLabel label="Update available" attention />}
        </View>
        <Button label={item.installed ? item.changed ? 'Review update' : 'Manage access' : 'Add'} accessibilityLabel={`${item.installed ? item.changed ? 'Review update for' : 'Manage access for' : 'Add'} ${item.title} from ${item.location}`} icon={item.installed ? 'settings-outline' : 'add-outline'} disabled={busy || !connected}
          onPress={() => run(async signal => {
            const value = readHarnessReview(await api.resource('harnesses', signal, {action: item.installed ? 'review-update' : 'review', candidate: item.id}))
            signal.throwIfAborted(); setReview(value); setAdded(undefined)
          })} />
      </View>)}
      {pending.map(item => <View key={item.id} style={{gap: 8, padding: 18, borderRadius: 16, backgroundColor: color.surface}}>
        <Text style={{color: color.ink, fontWeight: '600'}}>{item.title} · {item.location}</Text>
        <StatusLabel label="Saved · ready to apply" attention />
        {apply && <Button label={applying ? 'Applying update…' : `Apply saved connection for ${item.title}`} disabled={busy || !connected} onPress={() => run(async () => {await activate()})} />}
      </View>)}
      {!candidates.length && !pending.length && snapshot.value && !snapshot.value.scanning && <Text style={{color: color.secondary, lineHeight: 21}}>
        {snapshot.value.candidates.length ? 'Your detected agents have already been added.' : 'No supported agents were found in the checked locations.'}
      </Text>}
    </>}
    {snapshot.value?.incomplete && <Text style={{color: color.secondary, lineHeight: 21}}>Some locations could not be checked. You can use the agents already found and refresh later.</Text>}
    {!!error && <View accessibilityRole="alert" style={{gap: 6}}><Text style={{color: color.danger}}>This change could not be completed. Refresh to check what was saved before trying again.</Text>
      <Details label="Details"><Text selectable style={{color: color.secondary}}>{error}</Text></Details></View>}
  </View>
}

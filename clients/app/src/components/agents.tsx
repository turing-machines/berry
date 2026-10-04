import {useState, type ReactNode} from 'react'
import {Text, View, useWindowDimensions} from 'react-native'
import type {Agent, Api} from '../../../shared/api.ts'
import type {Snapshot} from '../conversation.ts'
import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'
import {AgentUpdate} from './agent-update.tsx'
import {CollectionPage, CollectionSearch, CollectionEmpty, CollectionIcon, Details, StatusLabel, displayName} from './collection.tsx'
import type {InterfaceOffer} from './surface.tsx'

export function Agents({api, state, offers, renderOffer, open, launch, remove, refresh, configure}: {
  api: Api; state: Snapshot; offers: readonly InterfaceOffer[]; renderOffer(offer: InterfaceOffer): ReactNode
  open(id: string): void; launch(id: string): void; remove(id: string): Promise<void>; refresh(): Promise<void>; configure(): void
}) {
  const {color} = useTheme(), {width} = useWindowDimensions()
  const [search, setSearch] = useState(''), [selected, setSelected] = useState<string>()
  const [confirmRemove, setConfirmRemove] = useState(false), [removing, setRemoving] = useState(false)
  const agents = state.agents ?? [], agent = agents.find(item => item.id === selected)
  const connected = state.status === 'connected' && !state.resetting && !state.launching
  const navigate = (id?: string) => {setSelected(id); setConfirmRemove(false)}
  const actions = (item: Agent) => {
    const label = item.title ?? item.name
    return item.conversation ? <Button label="Open" accessibilityLabel={`Open ${label}`} primary icon="arrow-forward" disabled={!item.available || !connected}
      onPress={() => open(item.id)} /> : offers.filter(offer => offer.target === item.target && (!item.selection || offer.selection?.id === item.selection.id)).map(renderOffer)
  }
  if (agent) {
    const label = agent.title ?? agent.name
    const siblings = agents.filter(item => item.selection?.id === agent.selection?.id && item.id !== agent.id)
    const bundled = siblings.length > 0
    const removeLabel = bundled ? 'Remove bundle' : 'Remove agent'
    return <CollectionPage key={agent.id} title={displayName(agent)} description={agent.description}>
      <View style={{alignItems: 'flex-start'}}><Button label="Back to agents" icon="arrow-back" onPress={() => navigate()} /></View>
      <View style={{padding: 24, gap: 18, borderRadius: 18, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
        <View style={{flexDirection: 'row', alignItems: 'center', gap: 12}}>
          <CollectionIcon icon="sparkles-outline" /><StatusLabel label={agent.available ? agent.reason ? 'Some tools need attention' : 'Ready to use' : 'Needs setup'} attention={!agent.available || !!agent.reason} />
        </View>
        {(!agent.available || !!agent.reason) && <>
          <Text style={{color: color.secondary, lineHeight: 22}}>{agent.available
            ? 'You can open this agent, but some of its tools are unavailable. Review its connections before using those tools.'
            : 'A connection or tool this agent needs has changed. Review its setup to start new work. Your saved work is kept.'}</Text>
          <View style={{alignItems: 'flex-start'}}><Button label="Open component settings" icon="settings-outline" onPress={configure} /></View>
        </>}
        <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>{actions(agent)}
          {agent.conversation && agent.id !== state.entry && <Button label="Start new work" accessibilityLabel={`New instance of ${label}`} icon="add-outline"
            disabled={!agent.available || !connected} onPress={() => launch(agent.id)} />}
        </View>
        {agent.conversation && agent.id !== state.entry && <Text style={{color: color.muted, fontSize: 12, lineHeight: 19}}>Start new work for a separate conversation. Open returns to your existing conversation.</Text>}
      </View>
      {agent.selection && <View style={{padding: 24, gap: 12, borderRadius: 18, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
        <Text style={{color: color.ink, fontSize: 16, fontWeight: '600'}}>Connections & tools</Text>
        <Text style={{color: color.secondary, lineHeight: 22}}>After changing components, check whether this agent can use the updated setup.</Text>
        {bundled && <Text style={{color: color.secondary, lineHeight: 22}}>Installed together with {siblings.map(displayName).join(', ')}. Updates apply to all agents in this bundle.</Text>}
        <AgentUpdate api={api} agent={agent} connected={!!connected} updated={refresh} {...(agent.conversation ? {launch: () => launch(agent.id)} : {})} />
      </View>}
      <Details><Text selectable style={{color: color.secondary, fontSize: 12}}>Agent: {agent.id}</Text>
        {agent.selection && <Text selectable style={{color: color.secondary, fontSize: 12}}>Installation: {agent.selection.id}</Text>}
        {!!agent.reason && <Text selectable style={{color: color.secondary, fontSize: 12}}>{agent.reason}</Text>}
      </Details>
      {agent.selection && <View style={{gap: 12, paddingTop: 20, borderTopWidth: 1, borderColor: color.border}}>
        <Text style={{color: color.ink, fontWeight: '600'}}>{removeLabel}</Text>
        <Text style={{color: color.secondary, lineHeight: 22}}>{bundled ? 'Remove all agents installed in this bundle.' : 'Remove it from Agents.'} Saved work and open conversations stay in My work.</Text>
        {confirmRemove && <Text style={{color: color.ink}}>{bundled
          ? `Remove ${[agent, ...siblings].map(displayName).join(', ')} from your agents?`
          : `Remove ${displayName(agent)} from your agents?`}</Text>}
        <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>{confirmRemove ? <>
          <Button label="Confirm removal" disabled={!connected || removing} onPress={() => {
            setRemoving(true)
            void remove(agent.id).finally(() => setRemoving(false))
          }} /><Button label="Keep agent" disabled={removing} onPress={() => setConfirmRemove(false)} />
        </> : <Button label={removeLabel} accessibilityLabel={`Remove ${label}${bundled ? ' bundle' : ''}`} icon="trash-outline" disabled={!connected} onPress={() => setConfirmRemove(true)} />}</View>
      </View>}
      {!!state.error && <View accessibilityRole="alert"><Text style={{color: color.danger}}>This change could not be completed.</Text><Details><Text selectable style={{color: color.secondary}}>{state.error}</Text></Details></View>}
    </CollectionPage>
  }
  const matching = agents.filter(item => [item.title, item.name, item.description].some(value => value?.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())))
  const standalone = offers.filter(offer => !agents.some(agent => agent.target === offer.target && (!agent.selection || agent.selection.id === offer.selection?.id)))
    .filter(offer => (offer.title + ' ' + offer.fallback).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  return <CollectionPage title="Agents" description="Choose an agent to help you get something done.">
    {agents.length > 4 && <CollectionSearch label="Search agents" value={search} onChange={setSearch} />}
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 16}}>
      {matching.map(item => <View key={item.id} testID={`agent-${item.id}`} style={{width: width >= 1000 ? '48%' : '100%', flexGrow: 1, padding: 24, gap: 16, borderRadius: 20, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
        <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12}}>
          <CollectionIcon icon="sparkles-outline" />
          <Button label={`Manage ${item.title ?? item.name}`} icon="ellipsis-horizontal" compact onPress={() => navigate(item.id)} />
        </View>
        <View style={{gap: 8, flexGrow: 1}}>
          <Text style={{color: color.ink, fontSize: 19, fontWeight: '600'}}>{displayName(item)}</Text>
          <Text numberOfLines={3} style={{color: color.secondary, fontSize: 14, lineHeight: 22}}>{item.description}</Text>
        </View>
        {agents.filter(other => (other.title ?? other.name) === (item.title ?? item.name)).length > 1
          && <Text style={{color: color.muted, fontSize: 12}}>Agent {agents.filter(other => (other.title ?? other.name) === (item.title ?? item.name)).findIndex(other => other.id === item.id) + 1}</Text>}
        {(!item.available || !!item.reason) && <StatusLabel label={item.available ? 'Some tools need attention' : 'Needs setup'} attention />}
        <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between'}}>
          {actions(item)}
          {!item.available && <Button label="Review setup" accessibilityLabel={`Review setup for ${item.title ?? item.name}`} onPress={() => navigate(item.id)} />}
          {!item.conversation && !offers.some(offer => offer.target === item.target) && <Text style={{color: color.muted, fontSize: 12}}>Available through its supported interfaces</Text>}
        </View>
      </View>)}
    </View>
    {standalone.map(offer => <View key={`${offer.selection?.id}/${offer.root}/${offer.name}`} style={{padding: 24, gap: 12, borderRadius: 20, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border}}>
      <Text style={{color: color.ink, fontSize: 18, fontWeight: '600'}}>{offer.title}</Text>
      <Text style={{color: color.secondary, lineHeight: 22}}>{offer.fallback}</Text>
      {!!offer.reason && <><StatusLabel label="Needs attention" attention /><Details><Text selectable style={{color: color.secondary}}>{offer.reason}</Text></Details></>}
      <View style={{alignItems: 'flex-start'}}>{renderOffer(offer)}</View>
    </View>)}
    {!matching.length && !standalone.length && <CollectionEmpty icon="sparkles-outline" title={search ? 'No matching agents' : 'Your agents will appear here'}
      description={search ? 'Try a different name or clear your search.' : 'Installed agents are available here once their setup is complete.'}>
      {search ? <Button label="Clear search" onPress={() => setSearch('')} /> : <Button label="Open component settings" onPress={configure} />}
    </CollectionEmpty>}
    {!!state.error && <View accessibilityRole="alert"><Text style={{color: color.danger}}>The agent could not be opened. Try again or review its setup.</Text><Details><Text selectable style={{color: color.secondary}}>{state.error}</Text></Details></View>}
  </CollectionPage>
}

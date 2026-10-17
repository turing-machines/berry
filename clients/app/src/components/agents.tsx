import {Notice} from '../ui/notice.tsx'
import {useState, type ReactNode} from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {Agent, Api, PendingAgent} from '../../../shared/api.ts'
import type {Snapshot} from '../client.ts'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {BundleInstall} from './bundle-install.tsx'
import type {Environment} from '../platform/contracts.ts'
import {AgentUpdate} from './agent-update.tsx'
import {PendingAgentSetup} from './pending-agent-setup.tsx'
import {CollectionGrid, CollectionPage, CollectionSearch, CollectionEmpty, Details, StatusLabel, displayName, listText} from '../ui/collection.tsx'
import {AgentIcon} from './agent-icon.tsx'
import type {InterfaceOffer} from './surface.tsx'
import {DiscoveredAgents} from './discovered-agents.tsx'
import {serviceRecipient, servicePresentation, type ServiceView} from '../../../../server/presentation.ts'

export function Agents({api, environment, state, pendingAgents, offers, renderOffer, services, openService, open, launch, remove, refresh, configure, initialAgent, apply}: {
  api: Api; environment: Environment; state: Snapshot; offers: readonly InterfaceOffer[]; renderOffer(offer: InterfaceOffer): ReactNode
  services: readonly ServiceView[]; openService(id: string): void
  pendingAgents: readonly PendingAgent[]
  open(id: string): Promise<void>; launch(id: string): void; remove(id: string): Promise<void>; refresh(): Promise<void>; configure(required?: readonly string[]): void; initialAgent?: string | undefined
  apply?(id?: string): Promise<void>
}) {
  const {color, scaled, radius, font} = useStyle()
  const [search, setSearch] = useState(''), [selected, setSelected] = useState<string | undefined>(initialAgent)
  const [confirmRemove, setConfirmRemove] = useState(false), [removing, setRemoving] = useState(false)
  const [error, setError] = useState('')
  const agents = state.agents ?? [], agent = agents.find(item => item.id === selected)
  const listed = [...agents, ...pendingAgents], pending = pendingAgents.find(item => item.id === selected)
  const connected = state.status === 'connected' && !state.resetting && !state.launching
  const navigate = (id?: string) => {setSelected(id); setConfirmRemove(false); setError('')}
  // A card offers one way in. An agent that still needs something opens its
  // page, which walks through what it needs; the list itself carries no chores.
  const actions = (item: Agent | PendingAgent) => {
    const label = item.title ?? item.name
    if ('pending' in item || !item.available) return <Button label="Open" accessibilityLabel={`Open ${label}`} primary icon="forward" onPress={() => navigate(item.id)} />
    // An agent without a conversation is used through the page it serves.
    const served = !item.conversation ? item.selection?.preparation : undefined
    const page = served ? services.find(service => servicePresentation(service) === 'web/1' && serviceRecipient(service) === served) : undefined
    if (page) return <Button label="Open" accessibilityLabel={`Open ${label}`} primary icon="forward" onPress={() => openService(page.id)} />
    return item.conversation ? <Button label="Open" accessibilityLabel={`Open ${label}`} primary icon="forward" disabled={!connected}
      onPress={() => open(item.id)} /> : <>
        {item.acceptsEmptyInput && <Button label="Start" accessibilityLabel={`Start ${label}`} primary icon="play" disabled={!item.available || !connected}
          onPress={() => launch(item.id)} />}
        {offers.filter(offer => offer.target === item.target && (!item.selection || offer.selection?.id === item.selection.id)).map(renderOffer)}
      </>
  }
  if (pending) {
    const siblings = pendingAgents.filter(item => item.installation === pending.installation), bundled = siblings.length > 1
    return <CollectionPage title={pending.title} description={pending.description}>
      <View style={{alignItems: 'flex-start'}}><Button label="Back to agents" icon="back" onPress={() => navigate()} /></View>
      <View style={{padding: scaled(24), gap: scaled(16), borderRadius: radius(18), borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
        <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(12)}}><AgentIcon name={pending.title} icons={pending.icons} /><StatusLabel label="Needs setup" attention /></View>
        <Text style={{color: color.secondary, fontSize: scaled(15), lineHeight: scaled(23)}}>This agent is configured on your machine. Review its required connections and access to finish setup.</Text>
        <PendingAgentSetup key={`${pending.installation}:${pending.version}`} api={api} pending={pending} connected={!!connected} updated={refresh} />
        <View style={{alignItems: 'flex-start'}}><Button label="Open component settings" icon="settings" onPress={configure} /></View>
        <Details label="Setup details"><Text selectable style={{color: color.secondary, fontSize: scaled(13)}}>{pending.reason}</Text></Details>
      </View>
      <View style={{gap: scaled(12), paddingTop: scaled(20), borderTopWidth: 1, borderColor: color.border}}>
        <Text style={{color: color.ink, fontWeight: font.weight.semibold}}>{bundled ? 'Remove bundle' : 'Remove agent'}</Text>
        <Text style={{color: color.secondary, lineHeight: scaled(22)}}>Remove {listText(siblings.map(item => item.title))} from this machine's configuration. Conversations and results stay in History.</Text>
        {confirmRemove && <Text style={{color: color.ink}}>Remove {listText(siblings.map(item => item.title))} from your agents?</Text>}
        <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(8)}}>{confirmRemove ? <>
          <Button label="Confirm removal" disabled={!connected || removing} onPress={() => {
            setRemoving(true); setError('')
            void api.selectInstallation(pending.installation, pending.version, null, new AbortController().signal)
              .then(() => {navigate(); return refresh()})
              .catch(error => setError(error instanceof Error ? error.message : 'Could not remove this agent'))
              .finally(() => setRemoving(false))
          }} /><Button label="Keep agent" disabled={removing} onPress={() => setConfirmRemove(false)} />
        </> : <Button label={bundled ? 'Remove bundle' : 'Remove agent'} accessibilityLabel={`Remove ${pending.title}${bundled ? ' bundle' : ''}`}
          icon="delete" disabled={!connected} onPress={() => setConfirmRemove(true)} />}</View>
        {!!error && <Notice>{error}</Notice>}
      </View>
    </CollectionPage>
  }
  if (agent) {
    const label = agent.title ?? agent.name
    const siblings = agents.filter(item => item.selection?.id === agent.selection?.id && item.id !== agent.id)
    const bundled = siblings.length > 0
    const removeLabel = bundled ? 'Remove bundle' : 'Remove agent'
    return <CollectionPage key={agent.id} title={displayName(agent)} description={agent.description}>
      <View style={{alignItems: 'flex-start'}}><Button label="Back to agents" icon="back" onPress={() => navigate()} /></View>
      <View style={{padding: scaled(24), gap: scaled(18), borderRadius: radius(18), borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
        <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(12)}}>
          <AgentIcon name={displayName(agent)} icons={agent.icons} /><StatusLabel label={agent.available ? agent.reason ? 'Some tools need attention' : 'Ready to use' : 'Needs setup'} attention={!agent.available || !!agent.reason} />
        </View>
        {(!agent.available || !!agent.reason) && <>
          <Text style={{color: color.secondary, lineHeight: scaled(22)}}>{agent.available
            ? 'You can open this agent, but some of its tools are unavailable. Review its connections before using those tools.'
            : 'A connection or tool this agent needs has changed. Review its setup to use it again. Your conversations and results are kept.'}</Text>
          <View style={{alignItems: 'flex-start'}}><Button label="Open component settings" icon="settings" onPress={configure} /></View>
        </>}
        <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(8)}}>{actions(agent)}
          {agent.conversation && <Button label="New conversation" accessibilityLabel={`New conversation with ${label}`} icon="compose"
            disabled={!agent.available || !connected} onPress={() => launch(agent.id)} />}
        </View>
        {agent.conversation && <Text style={{color: color.secondary, fontSize: scaled(14), lineHeight: scaled(21)}}>Open returns to your existing conversation. New conversation starts a separate one.</Text>}
      </View>
      <DiscoveredAgents api={api} state={state} refresh={refresh} open={open} {...(apply ? {apply} : {})} agent={agent.id} />
      {agent.selection && <View style={{padding: scaled(24), gap: scaled(12), borderRadius: radius(18), borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
        <Text style={{color: color.ink, fontSize: scaled(16), fontWeight: font.weight.semibold}}>Connections & tools</Text>
        <Text style={{color: color.secondary, lineHeight: scaled(22)}}>After changing components, check whether this agent can use the updated setup.</Text>
        {bundled && <Text style={{color: color.secondary, lineHeight: scaled(22)}}>Installed together with {listText(siblings.map(displayName))}. Updates apply to all agents in this bundle.</Text>}
        <AgentUpdate api={api} agent={agent} connected={!!connected} updated={refresh} {...(agent.conversation ? {launch: () => launch(agent.id)} : {})} />
      </View>}
      <Details><Text selectable style={{color: color.secondary, fontSize: scaled(12)}}>Agent: {agent.id}</Text>
        {agent.selection && <Text selectable style={{color: color.secondary, fontSize: scaled(12)}}>Installation: {agent.selection.id}</Text>}
        {!!agent.reason && <Text selectable style={{color: color.secondary, fontSize: scaled(12)}}>{agent.reason}</Text>}
      </Details>
      {agent.selection && <View style={{gap: scaled(12), paddingTop: scaled(20), borderTopWidth: 1, borderColor: color.border}}>
        <Text style={{color: color.ink, fontWeight: font.weight.semibold}}>{removeLabel}</Text>
        <Text style={{color: color.secondary, lineHeight: scaled(22)}}>{bundled ? 'Remove all agents installed in this bundle.' : 'Remove it from your installed agents.'} Conversations and results stay in History. Open views are kept.</Text>
        {confirmRemove && <Text style={{color: color.ink}}>{bundled
          ? `Remove ${listText([agent, ...siblings].map(displayName))} from your agents?`
          : `Remove ${displayName(agent)} from your agents?`}</Text>}
        <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(8)}}>{confirmRemove ? <>
          <Button label="Confirm removal" disabled={!connected || removing} onPress={() => {
            setRemoving(true)
            void remove(agent.id).finally(() => setRemoving(false))
          }} /><Button label="Keep agent" disabled={removing} onPress={() => setConfirmRemove(false)} />
        </> : <Button label={removeLabel} accessibilityLabel={`Remove ${label}${bundled ? ' bundle' : ''}`} icon="delete" disabled={!connected} onPress={() => setConfirmRemove(true)} />}</View>
      </View>}
      {!!state.error && <View accessibilityRole="alert"><Text style={{color: color.danger}}>This change could not be completed.</Text><Details><Text selectable style={{color: color.secondary}}>{state.error}</Text></Details></View>}
    </CollectionPage>
  }
  const matching = listed.filter(item => [item.title, item.name, item.description].some(value => value?.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())))
  const standalone = offers.filter(offer => !agents.some(agent => agent.target === offer.target && (!agent.selection || agent.selection.id === offer.selection?.id)))
    .filter(offer => (offer.title + ' ' + offer.fallback).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  return <CollectionPage title="All agents" description="Your agents and what they can do." actions={<BundleInstall api={api} state={state} environment={environment} refresh={refresh} open={open} configure={configure} />}>
    {listed.length > 4 && <CollectionSearch label="Search agents" value={search} onChange={setSearch} />}
    <DiscoveredAgents api={api} state={state} search={search} refresh={refresh} open={open} {...(apply ? {apply} : {})} />
    <CollectionGrid>
      {matching.map(item => <View key={item.id} testID={`agent-${item.id}`} style={{flexGrow: 1, padding: scaled(24), gap: scaled(16), borderRadius: radius(20), borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
        <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: scaled(12)}}>
          <AgentIcon name={displayName(item)} icons={item.icons} />
          <Button label={`Manage ${item.title ?? item.name}`} icon="more" compact onPress={() => navigate(item.id)} />
        </View>
        <View style={{gap: scaled(8), flexGrow: 1}}>
          <Text style={{color: color.ink, fontSize: scaled(19), fontWeight: font.weight.semibold}}>{displayName(item)}</Text>
          <Text numberOfLines={3} style={{color: color.secondary, fontSize: scaled(14), lineHeight: scaled(22)}}>{item.description}</Text>
        </View>
        <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(8), alignItems: 'center', justifyContent: 'space-between'}}>
          {actions(item)}
        </View>
      </View>)}
    </CollectionGrid>
    {standalone.map(offer => <View key={`${offer.selection?.id}/${offer.root}/${offer.name}`} style={{padding: scaled(24), gap: scaled(12), borderRadius: radius(20), backgroundColor: color.surface, borderWidth: 1, borderColor: color.border}}>
      <Text style={{color: color.ink, fontSize: scaled(18), fontWeight: font.weight.semibold}}>{offer.title}</Text>
      <Text style={{color: color.secondary, lineHeight: scaled(22)}}>{offer.fallback}</Text>
      {!!offer.reason && <><StatusLabel label="Needs attention" attention /><Details><Text selectable style={{color: color.secondary}}>{offer.reason}</Text></Details></>}
      <View style={{alignItems: 'flex-start'}}>{renderOffer(offer)}</View>
    </View>)}
    {!matching.length && !standalone.length && <CollectionEmpty icon="model" title={search ? 'No matching agents' : 'Your agents will appear here'}
      description={search ? 'Try a different name or clear your search.' : 'No agents are configured on this machine.'}>
      {search && <Button label="Clear search" onPress={() => setSearch('')} />}
    </CollectionEmpty>}
    {!!state.error && <View accessibilityRole="alert"><Text style={{color: color.danger}}>The agent could not be opened. Try again or review its setup.</Text><Details><Text selectable style={{color: color.secondary}}>{state.error}</Text></Details></View>}
  </CollectionPage>
}

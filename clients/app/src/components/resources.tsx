import {useState} from 'react'
import {Pressable, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {Api, Instance} from '../../../shared/api.ts'
import type {Snapshot} from '../client.ts'
import type {Environment} from '../platform/contracts.ts'
import type {InstalledComponentView} from '../../../../machine/ui/components.ts'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {CollectionGrid, CollectionPage, CollectionSearch, CollectionEmpty, CollectionIcon, Details, StatusLabel, displayName} from '../ui/collection.tsx'
import {OpenInstanceWindow} from './instance-view.tsx'
import {AgentIcon} from './agent-icon.tsx'
import type {ServiceView} from './service.tsx'
import type {SurfaceView} from './surface.tsx'
import {serviceHasView} from '../views.ts'
import {instanceStatus} from '../presentation.ts'
import {Schedules} from './schedules.tsx'

import type {ScheduleView} from '../../../../server/observations.ts'
export type {ScheduleView} from '../../../../server/observations.ts'

export function activityTime(timestamp: number) {
  const date = new Date(timestamp), today = new Date()
  if (date.toDateString() === today.toDateString()) return 'Today, ' + date.toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'})
  return date.toLocaleDateString([], {month: 'short', day: 'numeric', ...(date.getFullYear() !== today.getFullYear() ? {year: 'numeric'} : {})})
}

export function Resources({api, tab, navigate, state, environment, componentViews, surfaces, pending, services, schedules, schedulesConnected, error,
  openInstance, openComponent, openSurface, openService, openAgents}: {
  api: Api
  tab: 'recent' | 'tools' | 'scheduled'; navigate(tab: 'recent' | 'tools' | 'scheduled'): void
  state: Snapshot; environment: Environment; componentViews: readonly InstalledComponentView[]; surfaces: readonly SurfaceView[]
  pending: readonly {id: string; error: string}[]; services: readonly ServiceView[]; schedules: readonly ScheduleView[]
  schedulesConnected: boolean; error: string; openInstance(id: string): void; openComponent(view: InstalledComponentView): void
  openSurface(view: SurfaceView): void; openService(id: string): void; openAgents(): void
}) {
  const {color, scaled, radius, font} = useStyle()
  const [search, setSearch] = useState(''), [filter, setFilter] = useState<'all' | 'working' | 'attention'>('all')
  const [details, setDetails] = useState<string>()
  const items = [...(state.instances ?? [])].sort((a, b) => b.revision - a.revision)
  const attention = (item: Instance) => !item.available || item.status === 'unknown' || !!item.outcome && ['failed', 'unknown', 'deadline'].includes(item.outcome.status)
  const matching = items.filter(item => [item.title, item.name, item.preview, item.id].some(value => value?.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
    && (filter === 'all' || (filter === 'working' ? item.status === 'running' : attention(item))))
  const card = {padding: scaled(20), gap: scaled(14), borderRadius: radius(16), borderWidth: 1, borderColor: color.border, backgroundColor: color.surface} as const
  const tools = tab === 'tools' || !!(componentViews.length || surfaces.length || pending.length || services.length)
  const scheduled = tab === 'scheduled' || !!schedules.length
  return <CollectionPage title={{recent: 'History', tools: 'Tools', scheduled: 'Scheduled'}[tab]}
    description={{recent: 'Your conversations and results.', tools: 'Open the tools, saved views and services available on your machine.', scheduled: 'Your reminders and recurring activities.'}[tab]}>
    {/* A section appears once it has something to show, like search below. */}
    {(tools || scheduled) && <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(6), paddingBottom: scaled(12), borderBottomWidth: 1, borderColor: color.border}}>
      <Button label="Recent" icon="history" selected={tab === 'recent'} onPress={() => navigate('recent')} />
      {tools && <Button label="Tools" icon="tool" selected={tab === 'tools'} onPress={() => navigate('tools')} />}
      {scheduled && <Button label="Scheduled" icon="schedule" selected={tab === 'scheduled'} onPress={() => navigate('scheduled')} />}
    </View>}
    {state.status !== 'connected' && <Text accessibilityRole="alert" style={{color: color.secondary}}>Reconnecting. This list may not be up to date.</Text>}
    {tab === 'recent' ? <>
      {items.length > 4 && <>
        <CollectionSearch label="Search history" value={search} onChange={setSearch} />
        <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(4)}}>
          <Button label="All" selected={filter === 'all'} onPress={() => setFilter('all')} />
          <Button label="Running" selected={filter === 'working'} onPress={() => setFilter('working')} />
          <Button label="Needs attention" selected={filter === 'attention'} onPress={() => setFilter('attention')} />
        </View>
      </>}
      <CollectionGrid>{matching.map(item => {
        const label = item.title ?? item.name, expanded = details === item.id
        // The card opens its conversation, like a row in Messages: who it is
        // with, what it is about, when, and a status only when one matters.
        return <View key={item.id} testID={`instance-${item.id}`} style={{...card, flexGrow: 1}}>
          <View style={{flexDirection: 'row', alignItems: 'flex-start', gap: scaled(8)}}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Open ${label}`} disabled={!!state.resetting || !!state.selecting} onPress={() => openInstance(item.id)}
              style={{flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: scaled(14)}}>
              {item.icons ? <AgentIcon name={displayName(item)} icons={item.icons} size={44} /> : <CollectionIcon icon={item.conversation ? 'conversation' : 'document'} />}
              <View style={{flex: 1, minWidth: 0, gap: scaled(4)}}>
                <Text numberOfLines={1} style={{color: color.ink, fontSize: scaled(15), fontWeight: font.weight.semibold}}>{displayName(item)}</Text>
                {!!item.preview && <Text numberOfLines={2} style={{color: color.secondary, fontSize: scaled(14), lineHeight: scaled(20)}}>{item.preview}</Text>}
                <Text style={{color: color.muted, fontSize: scaled(12)}}>{activityTime(item.updatedAt)}</Text>
                {(item.status !== 'idle' || attention(item)) && <View style={{alignItems: 'flex-start', paddingTop: scaled(4)}}><StatusLabel label={instanceStatus(item)} attention={attention(item)} /></View>}
              </View>
            </Pressable>
            <Button label={`Details for ${label}`} icon="more" compact selected={expanded} onPress={() => setDetails(expanded ? undefined : item.id)} />
          </View>
          {!item.available && <Text style={{color: color.secondary, fontSize: scaled(14), lineHeight: scaled(21)}}>Your history is saved. This agent is unavailable right now; the conversation continues when it is available again.</Text>}
          {expanded && <View style={{gap: scaled(10), borderTopWidth: 1, borderColor: color.border, paddingTop: scaled(12)}}>
            {state.machineId && state.generation !== undefined && <OpenInstanceWindow environment={environment} label={`Open ${label} in new window`}
              target={{kind: 'instance', machineId: state.machineId, generation: state.generation, id: item.id}} />}
            <Text style={{color: color.secondary, fontSize: scaled(12)}}>Last activity: {new Date(item.updatedAt).toLocaleString()}</Text>
            <Details><Text selectable style={{color: color.secondary, fontSize: scaled(12)}}>Instance: {item.id}</Text>
              <Text selectable style={{color: color.secondary, fontSize: scaled(12)}}>Status: {item.status}</Text>
              {!!item.reason && <Text selectable style={{color: color.secondary, fontSize: scaled(12)}}>{item.reason}</Text>}
            </Details>
          </View>}
        </View>
      })}</CollectionGrid>
      {!matching.length && <CollectionEmpty icon="conversations" title={items.length ? 'No matching history' : 'No history yet'}
        description={items.length ? 'Try another search or show all history.' : 'Open an agent to get started. You can return to your conversations and results here.'}>
        {items.length ? <Button label="Show all history" onPress={() => {setSearch(''); setFilter('all')}} /> : <Button label="Browse agents" primary onPress={openAgents} />}
      </CollectionEmpty>}
    </> : tab === 'tools' ? <>
      {!!componentViews.length && <Text accessibilityRole="header" style={{color: color.ink, fontSize: scaled(16), fontWeight: font.weight.semibold}}>Tools</Text>}
      {componentViews.map(view => <View key={`${view.owner}/${view.id}`} style={card}>
        <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(14)}}><CollectionIcon icon="component" />
          <Text style={{flex: 1, color: color.ink, fontWeight: font.weight.semibold}}>{view.title}</Text>
          <Button label="Open" accessibilityLabel={`Open ${view.title}`} icon="forward" disabled={!view.available} onPress={() => openComponent(view)} />
        </View>
        {!view.available && <StatusLabel label="Unavailable" attention />}
        {!!view.reason && <Details><Text selectable style={{color: color.secondary}}>{view.reason}</Text></Details>}
      </View>)}
      {!!surfaces.length && <Text accessibilityRole="header" style={{color: color.ink, fontSize: scaled(16), fontWeight: font.weight.semibold}}>Saved views</Text>}
      {surfaces.map(item => <View key={item.surface} style={card}>
        <Text style={{color: color.ink, fontWeight: font.weight.semibold}}>{item.title}</Text>
        <Text numberOfLines={2} style={{color: color.secondary, lineHeight: scaled(21)}}>{item.fallback}</Text>
        <View style={{alignItems: 'flex-start'}}><Button label="Open" accessibilityLabel={`View interface: ${item.title}`} icon="forward" disabled={!item.active} onPress={() => openSurface(item)} /></View>
      </View>)}
      {!!pending.length && <View style={card}>
        <StatusLabel label="An action needs attention" attention />
        <Text style={{color: color.secondary, lineHeight: scaled(21)}}>A previous action could not be confirmed. Open its view to check before trying again.</Text>
        <Details>{pending.map(item => <Text key={item.id} selectable style={{color: color.secondary}}>{item.error}</Text>)}</Details>
      </View>}
      {!!services.length && <Text accessibilityRole="header" style={{color: color.ink, fontSize: scaled(16), fontWeight: font.weight.semibold}}>Sites and services</Text>}
      {services.map(item => <View key={item.id} testID={`service-${item.id}`} style={card}>
        <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(14)}}>
          <CollectionIcon icon={item.driver === 'http' ? 'globe' : 'terminal'} />
          <View style={{flex: 1, minWidth: 0, gap: scaled(6)}}><Text style={{color: color.ink, fontWeight: font.weight.semibold}}>{displayName(item)}</Text>
            <StatusLabel label={{starting: 'Starting', running: 'Running', stopped: 'Stopped', completed: 'Finished', failed: 'Failed', unknown: 'Status unavailable'}[item.status]}
              attention={item.status === 'failed' || item.status === 'unknown'} />
          </View>
          {serviceHasView(item) && <Button label="Open" accessibilityLabel={`Open ${item.name}`} icon="forward" onPress={() => openService(item.id)} />}
        </View>
        {!serviceHasView(item) && <Details label={`Details for ${item.name}`}>
          <Text selectable style={{color: color.secondary}}>{[item.reason, item.observation?.reason, item.observation?.stdout, item.observation?.stderr].filter(Boolean).join('\n') || 'This service has ended. Its data and history are retained.'}</Text>
        </Details>}
      </View>)}
      {!componentViews.length && !surfaces.length && !pending.length && !services.length && <CollectionEmpty icon="agents" title="No tools to open yet" description="Views from your components and agents will appear here when available." />}
    </> : <Schedules api={api} state={state} environment={environment} items={schedules} connected={schedulesConnected} />}
    {!!error && <View accessibilityRole="alert"><Text style={{color: color.danger}}>Something needs attention. Check the details before trying again.</Text><Details><Text selectable style={{color: color.secondary}}>{error}</Text></Details></View>}
  </CollectionPage>
}

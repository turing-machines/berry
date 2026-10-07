import {useState} from 'react'
import {Text, View} from 'react-native'
import type {Instance} from '../../../shared/api.ts'
import type {Snapshot} from '../client.ts'
import type {Environment} from '../platform/contracts.ts'
import type {InstalledComponentView} from '../../../../machine/ui/components.ts'
import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'
import {CollectionPage, CollectionSearch, CollectionEmpty, CollectionIcon, Details, StatusLabel, displayName} from './collection.tsx'
import {OpenInstanceWindow} from './instance-view.tsx'
import type {ServiceView} from './service.tsx'
import type {SurfaceView} from './surface.tsx'
import {serviceHasView} from '../views.ts'

import type {ScheduleView} from '../../../../server/observations.ts'
export type {ScheduleView} from '../../../../server/observations.ts'

export function instanceStatus(item: Instance) {
  if (!item.available) return 'Needs attention'
  if (item.status === 'unknown') return 'Status unavailable'
  if (item.status === 'running') return 'Running'
  if (item.status === 'idle') return item.waitingInput ? 'Waiting for you' : 'Ready'
  return item.outcome ? {completed: 'Finished', cancelled: 'Stopped', failed: 'Failed', deadline: 'Time limit reached', unknown: 'Result unconfirmed'}[item.outcome.status] : 'Finished'
}

export function activityTime(timestamp: number) {
  const date = new Date(timestamp), today = new Date()
  if (date.toDateString() === today.toDateString()) return 'Today, ' + date.toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'})
  return date.toLocaleDateString([], {month: 'short', day: 'numeric', ...(date.getFullYear() !== today.getFullYear() ? {year: 'numeric'} : {})})
}

export function Resources({tab, navigate, state, environment, componentViews, surfaces, pending, services, schedules, schedulesConnected, error,
  openInstance, openComponent, openSurface, openService, pauseSchedule, openAgents}: {
  tab: 'recent' | 'tools' | 'scheduled'; navigate(tab: 'recent' | 'tools' | 'scheduled'): void
  state: Snapshot; environment: Environment; componentViews: readonly InstalledComponentView[]; surfaces: readonly SurfaceView[]
  pending: readonly {id: string; error: string}[]; services: readonly ServiceView[]; schedules: readonly ScheduleView[]
  schedulesConnected: boolean; error: string; openInstance(id: string): void; openComponent(view: InstalledComponentView): void
  openSurface(view: SurfaceView): void; openService(id: string): void; pauseSchedule(id: string): void; openAgents(): void
}) {
  const {color} = useTheme()
  const [search, setSearch] = useState(''), [filter, setFilter] = useState<'all' | 'working' | 'attention'>('all')
  const [details, setDetails] = useState<string>()
  const items = [...(state.instances ?? [])].sort((a, b) => b.revision - a.revision)
  const attention = (item: Instance) => !item.available || item.status === 'unknown' || !!item.outcome && ['failed', 'unknown', 'deadline'].includes(item.outcome.status)
  const matching = items.filter(item => [item.title, item.name, item.preview, item.id].some(value => value?.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
    && (filter === 'all' || (filter === 'working' ? item.status === 'running' : attention(item))))
  const card = {padding: 20, gap: 14, borderRadius: 16, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface} as const
  return <CollectionPage title={{recent: 'History', tools: 'Tools', scheduled: 'Scheduled'}[tab]}
    description={{recent: 'Return to your conversations and results, even after closing a view or removing an agent.', tools: 'Open the tools, saved views and services available on your machine.', scheduled: 'Your reminders and recurring activities.'}[tab]}>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingBottom: 12, borderBottomWidth: 1, borderColor: color.border}}>
      <Button label="History" icon="time-outline" selected={tab === 'recent'} onPress={() => navigate('recent')} />
      <Button label="Tools" icon="construct-outline" selected={tab === 'tools'} onPress={() => navigate('tools')} />
      <Button label="Scheduled" icon="calendar-outline" selected={tab === 'scheduled'} onPress={() => navigate('scheduled')} />
    </View>
    {state.status !== 'connected' && <Text accessibilityRole="alert" style={{color: color.secondary}}>Reconnecting. This list may not be up to date.</Text>}
    {tab === 'recent' ? <>
      {!!items.length && <>
        <CollectionSearch label="Search history" value={search} onChange={setSearch} />
        <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 4}}>
          <Button label="All" selected={filter === 'all'} onPress={() => setFilter('all')} />
          <Button label="Running" selected={filter === 'working'} onPress={() => setFilter('working')} />
          <Button label="Needs attention" selected={filter === 'attention'} onPress={() => setFilter('attention')} />
        </View>
      </>}
      <View style={{gap: 10}}>{matching.map(item => {
        const label = item.title ?? item.name, expanded = details === item.id
        return <View key={item.id} testID={`instance-${item.id}`} style={card}>
          <View style={{flexDirection: 'row', alignItems: 'flex-start', gap: 14}}>
            <CollectionIcon icon={item.conversation ? 'chatbubble-ellipses-outline' : 'document-text-outline'} />
            <View style={{flex: 1, minWidth: 0, gap: 6}}>
              <Text numberOfLines={2} style={{color: color.ink, fontSize: 15, fontWeight: '600'}}>{item.preview || displayName(item)}</Text>
              <Text style={{color: color.muted, fontSize: 12}}>{item.preview ? displayName(item) + ' · ' : ''}{activityTime(item.updatedAt)}</Text>
            </View>
            <Button label={`Details for ${label}`} icon="ellipsis-horizontal" compact selected={expanded} onPress={() => setDetails(expanded ? undefined : item.id)} />
          </View>
          <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8}}>
            <StatusLabel label={instanceStatus(item)} attention={attention(item)} />
            <Button label={!item.available || item.status === 'terminated' ? 'View history' : 'Open'} accessibilityLabel={`Open instance of ${label}`}
              icon="arrow-forward" disabled={!!state.resetting || !!state.selecting} onPress={() => openInstance(item.id)} />
          </View>
          {!item.available && <Text style={{color: color.secondary, fontSize: 14, lineHeight: 21}}>Your history is saved. The original setup is unavailable, so this conversation cannot continue right now.</Text>}
          {expanded && <View style={{gap: 10, borderTopWidth: 1, borderColor: color.border, paddingTop: 12}}>
            {state.machineId && state.generation !== undefined && <OpenInstanceWindow environment={environment} label={`Open ${label} in new window`}
              target={{kind: 'instance', machineId: state.machineId, generation: state.generation, id: item.id}} />}
            <Text style={{color: color.secondary, fontSize: 12}}>Last activity: {new Date(item.updatedAt).toLocaleString()}</Text>
            <Details><Text selectable style={{color: color.secondary, fontSize: 12}}>Instance: {item.id}</Text>
              <Text selectable style={{color: color.secondary, fontSize: 12}}>Status: {item.status}</Text>
              {!!item.reason && <Text selectable style={{color: color.secondary, fontSize: 12}}>{item.reason}</Text>}
            </Details>
          </View>}
        </View>
      })}</View>
      {!matching.length && <CollectionEmpty icon="chatbubbles-outline" title={items.length ? 'No matching history' : 'No history yet'}
        description={items.length ? 'Try another search or show all history.' : 'Open an agent to get started. You can return to your conversations and results here.'}>
        {items.length ? <Button label="Show all history" onPress={() => {setSearch(''); setFilter('all')}} /> : <Button label="Browse agents" primary onPress={openAgents} />}
      </CollectionEmpty>}
    </> : tab === 'tools' ? <>
      {!!componentViews.length && <Text accessibilityRole="header" style={{color: color.ink, fontSize: 16, fontWeight: '600'}}>Tools</Text>}
      {componentViews.map(view => <View key={`${view.owner}/${view.id}`} style={card}>
        <View style={{flexDirection: 'row', alignItems: 'center', gap: 14}}><CollectionIcon icon="cube-outline" />
          <Text style={{flex: 1, color: color.ink, fontWeight: '600'}}>{view.title}</Text>
          <Button label="Open" accessibilityLabel={`Open ${view.title}`} icon="arrow-forward" disabled={!view.available} onPress={() => openComponent(view)} />
        </View>
        {!view.available && <StatusLabel label="Unavailable" attention />}
        {!!view.reason && <Details><Text selectable style={{color: color.secondary}}>{view.reason}</Text></Details>}
      </View>)}
      {!!surfaces.length && <Text accessibilityRole="header" style={{color: color.ink, fontSize: 16, fontWeight: '600'}}>Saved views</Text>}
      {surfaces.map(item => <View key={item.surface} style={card}>
        <Text style={{color: color.ink, fontWeight: '600'}}>{item.title}</Text>
        <Text numberOfLines={2} style={{color: color.secondary, lineHeight: 21}}>{item.fallback}</Text>
        <View style={{alignItems: 'flex-start'}}><Button label="Open" accessibilityLabel={`View interface: ${item.title}`} icon="arrow-forward" disabled={!item.active} onPress={() => openSurface(item)} /></View>
      </View>)}
      {!!pending.length && <View style={card}>
        <StatusLabel label="An action needs attention" attention />
        <Text style={{color: color.secondary, lineHeight: 21}}>A previous action could not be confirmed. Open its view to check before trying again.</Text>
        <Details>{pending.map(item => <Text key={item.id} selectable style={{color: color.secondary}}>{item.error}</Text>)}</Details>
      </View>}
      {!!services.length && <Text accessibilityRole="header" style={{color: color.ink, fontSize: 16, fontWeight: '600'}}>Sites and services</Text>}
      {services.map(item => <View key={item.id} testID={`service-${item.id}`} style={card}>
        <View style={{flexDirection: 'row', alignItems: 'center', gap: 14}}>
          <CollectionIcon icon={item.driver === 'http' ? 'globe-outline' : 'terminal-outline'} />
          <View style={{flex: 1, minWidth: 0, gap: 6}}><Text style={{color: color.ink, fontWeight: '600'}}>{item.name}</Text>
            <StatusLabel label={{starting: 'Starting', running: 'Running', stopped: 'Stopped', completed: 'Finished', failed: 'Failed', unknown: 'Status unavailable'}[item.status]}
              attention={item.status === 'failed' || item.status === 'unknown'} />
          </View>
          {serviceHasView(item) && <Button label="Open" accessibilityLabel={`Open ${item.name}`} icon="arrow-forward" onPress={() => openService(item.id)} />}
        </View>
        {!serviceHasView(item) && <Details label={`Details for ${item.name}`}>
          <Text selectable style={{color: color.secondary}}>{[item.reason, item.observation?.reason, item.observation?.stdout, item.observation?.stderr].filter(Boolean).join('\n') || 'This service has ended. Its data and history are retained.'}</Text>
        </Details>}
      </View>)}
      {!componentViews.length && !surfaces.length && !pending.length && !services.length && <CollectionEmpty icon="grid-outline" title="No tools to open yet" description="Views from your components and agents will appear here when available." />}
    </> : <>
      {schedules.map(item => <View key={item.id} style={card}>
        <Text style={{color: color.ink, fontWeight: '600'}}>{item.configuration.name}</Text>
        <StatusLabel label={item.status === 'active' ? 'Scheduled' : item.status === 'paused' ? 'Paused' : item.status === 'completed' ? 'Finished' : item.status === 'failed' ? 'Needs attention' : 'Status unavailable'} attention={!!item.reason} />
        <Text style={{color: color.secondary, fontSize: 12}}>{item.runs} {item.runs === 1 ? 'run' : 'runs'}</Text>
        {!!item.reason && <Details><Text selectable style={{color: color.secondary}}>{item.reason}</Text></Details>}
        <View style={{alignItems: 'flex-start'}}><Button label="Pause" accessibilityLabel={`Pause ${item.configuration.name}`} icon="pause-outline" disabled={!schedulesConnected || item.status !== 'active'} onPress={() => pauseSchedule(item.id)} /></View>
      </View>)}
      {!schedules.length && <CollectionEmpty icon="calendar-outline" title="Nothing scheduled" description="Reminders and recurring activities will appear here once they are set up." />}
    </>}
    {!!error && <View accessibilityRole="alert"><Text style={{color: color.danger}}>Something needs attention. Check the details before trying again.</Text><Details><Text selectable style={{color: color.secondary}}>{error}</Text></Details></View>}
  </CollectionPage>
}

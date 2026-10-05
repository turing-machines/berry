import {Pressable, Text, View, useWindowDimensions} from 'react-native'
import type {Snapshot} from '../conversation.ts'
import type {PendingAgent} from '../../../shared/api.ts'
import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'
import {AgentIcon, CollectionEmpty, CollectionPage, Details, displayName, StatusLabel} from './collection.tsx'
import {activityTime, instanceStatus} from './resources.tsx'

export function Home({state, pendingAgents, pendingSetup, openAgent, openInstance, agents, history, tools, scheduled, configure}: {
  pendingSetup: boolean; pendingAgents: readonly PendingAgent[]
  state: Snapshot; openAgent(id: string): void; openInstance(id: string): void; agents(id?: string): void
  history(): void; tools(): void; scheduled(): void; configure(): void
}) {
  const {color} = useTheme(), {width} = useWindowDimensions()
  const installed = [...(state.agents ?? []), ...pendingAgents], recent = [...(state.instances ?? [])].sort((a, b) => b.revision - a.revision).slice(0, 3)
  const disabled = state.status !== 'connected' || !!state.resetting || !!state.selecting || !!state.launching
  return <CollectionPage title="Home" description="Your agents, conversations and tools, together in Berry."
    actions={<Button label="All agents" icon="grid-outline" onPress={() => agents()} />}>
    {state.status !== 'connected' && <Text accessibilityRole="alert" style={{color: color.secondary}}>Connecting to your machine. Saved items may not be up to date.</Text>}
    {!!state.error && <View accessibilityRole="alert" style={{gap: 8, padding: 16, backgroundColor: color.notice, borderRadius: 14}}>
      <Text style={{color: color.noticeInk, fontSize: 15}}>The agent could not be opened. Try again or review its setup in All agents.</Text>
      <Details><Text selectable style={{color: color.noticeInk}}>{state.error}</Text></Details>
    </View>}
    <View style={{gap: 16}}>
      <Text accessibilityRole="header" style={{color: color.ink, fontSize: 18, fontWeight: '600'}}>Your agents</Text>
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 12}}>{installed.slice(0, 12).map(agent => <Pressable key={agent.id}
        accessibilityRole="button" accessibilityLabel={`${agent.available && agent.conversation ? 'Open' : 'Review'} ${agent.title ?? agent.name}`}
        accessibilityState={{disabled}} disabled={disabled} onPress={() => agent.available && agent.conversation ? openAgent(agent.id) : agents(agent.id)}
        style={({pressed}) => ({width: width < 600 ? '47%' : 156, minHeight: 168, padding: 16, gap: 12, borderRadius: 20,
          alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? color.fill : color.surface,
          borderWidth: 1, borderColor: color.border, opacity: disabled ? 0.5 : 1})}>
        <AgentIcon name={displayName(agent)} large />
        <Text numberOfLines={2} style={{color: color.ink, fontSize: 15, lineHeight: 21, fontWeight: '600', textAlign: 'center'}}>{displayName(agent)}</Text>
        {(!agent.available || !!agent.reason) && <Text style={{color: color.danger, fontSize: 13}}>{agent.available ? 'Needs attention' : 'Needs setup'}</Text>}
      </Pressable>)}</View>
      {!installed.length && <CollectionEmpty icon="grid-outline" title="Make yourself at home" description={pendingSetup
        ? 'Some configured bundles need attention. Review setup for the details.'
        : 'Agents installed on this machine will appear here. Your history and tools remain available below.'}>
        {pendingSetup && <Button label="Finish setup" primary onPress={configure} />}
      </CollectionEmpty>}
    </View>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 6}}>
      <Button label="History" icon="time-outline" onPress={history} />
      <Button label="Tools" icon="construct-outline" onPress={tools} />
      <Button label="Scheduled" icon="calendar-outline" onPress={scheduled} />
    </View>
    <View style={{gap: 12}}>
      <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
        <Text accessibilityRole="header" style={{color: color.ink, fontSize: 18, fontWeight: '600'}}>Recent</Text>
        {!!recent.length && <Button label="View all history" onPress={history} />}
      </View>
      {recent.map(item => <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={`Return to ${displayName(item)}`}
        disabled={!!state.resetting || !!state.selecting} onPress={() => openInstance(item.id)}
        style={({pressed}) => ({flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 16, backgroundColor: pressed ? color.fill : color.surface})}>
        <AgentIcon name={displayName(item)} />
        <View style={{flex: 1, minWidth: 0, gap: 5}}>
          <Text numberOfLines={1} style={{color: color.ink, fontSize: 15, fontWeight: '500'}}>{item.preview || displayName(item)}</Text>
          <Text numberOfLines={1} style={{color: color.secondary, fontSize: 13}}>{displayName(item)} · {activityTime(item.updatedAt)}</Text>
          <StatusLabel label={instanceStatus(item)} attention={!item.available || item.status === 'unknown' || item.outcome?.status === 'failed'} />
        </View>
      </Pressable>)}
      {!recent.length && <Text style={{color: color.secondary, fontSize: 15, lineHeight: 23}}>Conversations and results will appear here as you use your agents.</Text>}
    </View>
  </CollectionPage>
}

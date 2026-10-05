import {ActivityIndicator, Text, View} from 'react-native'
import type {Snapshot} from '../conversation.ts'
import type {PendingAgent} from '../../../shared/api.ts'
import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'
import {CollectionEmpty, CollectionPage, Details} from './collection.tsx'

// The ordinary Home content is InstanceView. This is only its connection/setup
// state; it cannot open replacement work when the retained conversation is absent.
export function Home({state, pendingAgents, agents, configure, retry}: {
  state: Snapshot; pendingAgents: readonly PendingAgent[]; agents(): void; configure(): void; retry(): void
}) {
  const {color} = useTheme()
  const pending = pendingAgents.find(agent => state.home?.agentId ? agent.id === state.home.agentId : agent.installation === state.home?.installation)
  const selected = state.agents?.find(agent => agent.id === state.home?.agentId)
  const loading = !state.error && (state.status === 'connecting' || !!state.selecting)
  return <CollectionPage title="Home" description="Your ongoing conversation, always here."
    actions={<Button label="All agents" icon="grid-outline" onPress={agents} />}>
    {loading ? <ActivityIndicator accessibilityLabel="Opening Home" color={color.accent} />
      : <CollectionEmpty icon="chatbubble-ellipses-outline" title={pending ? `Set up ${pending.title}`
        : state.home?.instanceId ? 'Your conversation could not be opened' : 'Your Home agent is unavailable'}
        description={pending ? 'Finish the connection setup to open your Home conversation.'
          : state.home?.instanceId ? 'Your saved conversation is still on this machine. Reconnect to try opening it again.'
            : 'Review your agents and machine setup. Earlier conversations remain in History.'}>
        {pending || selected && !selected.available ? <Button label="Finish setup" primary onPress={configure} />
          : <Button label="Reconnect" primary onPress={retry} />}
      </CollectionEmpty>}
    {!!(state.error || pending?.reason || selected?.reason) && <View accessibilityRole="alert">
      <Details><Text selectable style={{color: color.secondary}}>{state.error || pending?.reason || selected?.reason}</Text></Details>
    </View>}
  </CollectionPage>
}

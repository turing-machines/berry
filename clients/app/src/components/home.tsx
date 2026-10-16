import {ActivityIndicator, Text} from 'react-native'
import type {Snapshot} from '../client.ts'
import type {PendingAgent} from '../../../shared/api.ts'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'
import {CollectionEmpty, CollectionPage, Details} from '../ui/collection.tsx'

// The ordinary Home content is AgentWorkspace. This is only its connection/setup
// state. Only the explicit first opening starts work; a retained Home is reused.
export function Home({state, pendingAgents, agents, configure, retry, open}: {
  state: Snapshot; pendingAgents: readonly PendingAgent[]; agents(): void; configure(): void; retry(): void; open(): void
}) {
  const {color} = useTheme()
  const pending = pendingAgents.find(agent => state.home?.agentId ? agent.id === state.home.agentId : agent.installation === state.home?.installation)
  const selected = state.agents?.find(agent => agent.id === state.home?.agentId)
  const ready = !state.home?.instanceId && selected?.available && selected.conversation
  // A machine still installing its agents has not decided Home yet.
  const loading = !state.error && (state.status === 'connecting' || !!state.selecting || !!state.initializing && !selected && !pending)
  return <CollectionPage title="Home" description="Your ongoing conversation, always here."
    actions={<Button label="All agents" icon="grid-outline" onPress={agents} />}>
    {loading ? <ActivityIndicator accessibilityLabel="Opening Home" color={color.accent} />
      : <CollectionEmpty icon="chatbubble-ellipses-outline" title={pending ? `Set up ${pending.title}`
        : state.home?.instanceId ? 'Your conversation could not be opened' : ready ? 'Your Home is ready' : 'Your Home agent is unavailable'}
        description={pending ? `${pending.title} needs one more step before it can chat with you.`
          : state.home?.instanceId ? 'Your saved conversation is still on this machine. Reconnect to try opening it again.'
            : ready ? 'Open your Home conversation to start.' : 'Review your agents and machine setup. Earlier conversations remain in History.'}>
        {pending || selected && !selected.available ? <Button label="Finish setup" primary onPress={configure} />
          : ready ? <Button label="Open Home" primary onPress={open} /> : <Button label="Reconnect" primary onPress={retry} />}
      </CollectionEmpty>}
    {/* The card above says what to do; the exact reason is only a detail of it. */}
    {!!(state.error || pending?.reason || selected?.reason) && <Details><Text selectable style={{color: color.secondary}}>{state.error || pending?.reason || selected?.reason}</Text></Details>}
  </CollectionPage>
}

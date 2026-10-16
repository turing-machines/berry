import {ActivityIndicator} from 'react-native'
import type {Snapshot} from '../client.ts'
import type {PendingAgent} from '../../../shared/api.ts'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'
import {CollectionEmpty, CollectionPage} from '../ui/collection.tsx'

// The ordinary Home content is AgentWorkspace. This is only its connection/setup
// state. Only the explicit first opening starts work; a retained Home is reused.
export function Home({state, pendingAgents, configure, retry, open}: {
  state: Snapshot; pendingAgents: readonly PendingAgent[]; configure(): void; retry(): void; open(): void
}) {
  const {color} = useTheme()
  const pending = pendingAgents.find(agent => state.home?.agentId ? agent.id === state.home.agentId : agent.installation === state.home?.installation)
  const selected = state.agents?.find(agent => agent.id === state.home?.agentId)
  const ready = !state.home?.instanceId && selected?.available && selected.conversation
  // A machine still installing its agents has not decided Home yet.
  const loading = !state.error && (state.status === 'connecting' || !!state.selecting || !!state.initializing && !selected && !pending)
  // Agents are one tap away in the taskbar; Home repeats nothing of it.
  return <CollectionPage title="Home" description="Your ongoing conversation, always here.">
    {loading ? <ActivityIndicator accessibilityLabel="Opening Home" color={color.accent} />
      : <CollectionEmpty icon="chatbubble-ellipses-outline" title={pending ? `Set up ${pending.title}`
        : state.home?.instanceId ? 'Your conversation couldn’t open' : ready ? 'Your Home is ready' : `${selected?.title || selected?.name || 'Your assistant'} couldn’t start`}
        description={pending ? `${pending.title} needs one more step before it can chat with you.`
          : state.home?.instanceId ? 'It is safe. Try again to open it.'
            : ready ? 'Open your Home conversation to start.' : 'Try again. It opens here as soon as it starts.'}>
        {pending || selected && !selected.available ? <Button label="Finish setup" primary onPress={configure} />
          : ready ? <Button label="Open Home" primary onPress={open} /> : <Button label="Try again" primary onPress={retry} />}
      </CollectionEmpty>}
    {/* The card says what to do; its exact reason belongs to the setup it opens. */}
  </CollectionPage>
}

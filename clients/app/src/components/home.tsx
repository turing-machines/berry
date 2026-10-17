import {useEffect} from 'react'
import {ActivityIndicator, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {Snapshot} from '../client.ts'
import type {PendingAgent} from '../../../shared/api.ts'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {displayName} from '../ui/collection.tsx'
import {AgentIcon} from './agent-icon.tsx'

// Home is the startup agent's conversation (AgentWorkspace). Until it is open,
// Home is that agent itself: it opens the conversation as soon as the agent
// can hold one, the machine readies an agent still being set up on its own,
// and only a failure asks the person for anything, to try again.
export function Home({state, pendingAgents, retry, open}: {
  state: Snapshot; pendingAgents: readonly PendingAgent[]; retry(): void; open(): void
}) {
  const {color, scaled, font} = useStyle()
  const pending = pendingAgents.find(agent => state.home?.agentId ? agent.id === state.home.agentId : agent.installation === state.home?.installation)
  const selected = state.agents?.find(agent => agent.id === state.home?.agentId)
  const settled = state.status === 'connected' && !state.selecting && !state.resetting
  const ready = settled && !state.error && !state.home?.instanceId && !!selected?.available && !!selected.conversation
  useEffect(() => {if (ready) open()}, [ready])
  const name = selected ? displayName(selected) : pending?.title ?? 'Your assistant'
  // A retained conversation that did not open, or an agent the machine could not start.
  const failure = !settled ? undefined : state.home?.instanceId ? 'Your conversation couldn’t open. It is safe; try again to open it.'
    : state.error || !selected && !pending && !state.initializing ? `${name} couldn’t start. Try again; it opens here as soon as it starts.` : undefined
  return <View testID="home" style={{flex: 1, alignItems: 'center', justifyContent: 'center', padding: scaled(24), gap: scaled(16)}}>
    <AgentIcon name={name} icons={selected?.icons ?? pending?.icons} size={56} />
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: scaled(20), fontWeight: font.weight.semibold}}>{name}</Text>
    {failure ? <>
      <Text style={{color: color.secondary, fontSize: scaled(15), lineHeight: scaled(22), textAlign: 'center', maxWidth: scaled(420)}}>{failure}</Text>
      <Button label="Try again" primary onPress={retry} />
    </> : <ActivityIndicator accessibilityLabel={`Opening ${name}`} color={color.muted} />}
  </View>
}

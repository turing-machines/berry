import {Text, View} from 'react-native'
import {selectedAgent, type Conversation, type Snapshot} from '../conversation.ts'
import {useTheme} from '../theme.tsx'
import {AgentIcon, displayName} from './collection.tsx'
import {Button} from './button.tsx'

export function ConversationWelcome({state, conversation}: {state: Snapshot; conversation: Conversation}) {
  const {color} = useTheme(), agent = selectedAgent(state)
  if (state.status === 'connecting' || state.selecting) return null
  if (!agent?.conversation) return <Text style={{color: color.secondary, textAlign: 'center', padding: 24}}>{agent ? 'View this agent’s result in Activity.' : 'Open an agent to begin.'}</Text>
  const disabled = !agent.available || state.status !== 'connected' || !!state.draft.text || !!state.draft.attachments.length || !!state.pending
  return <View style={{paddingVertical: 36, gap: 14, alignItems: 'center', maxWidth: 560, alignSelf: 'center'}}>
    <AgentIcon name={displayName(agent)} />
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: 26, fontWeight: '600', textAlign: 'center'}}>{displayName(agent)}</Text>
    <Text style={{color: color.secondary, fontSize: 15, lineHeight: 23, textAlign: 'center'}}>{agent.description}</Text>
    <Text style={{color: color.ink, fontSize: 16, textAlign: 'center'}}>Start with a message, or ask a question below.</Text>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8}}>
      {['What can you help me with?', 'How do I get started?'].map(text => <View key={text} style={{borderWidth: 1, borderColor: color.border, borderRadius: 12, backgroundColor: color.surface}}>
        <Button label={text} disabled={disabled} onPress={() => {
          const current = conversation.snapshot()
          if (!current.draft.text && !current.draft.attachments.length && !current.pending) void conversation.edit({...current.draft, text})
        }} />
      </View>)}
    </View>
    <Text style={{color: color.muted, fontSize: 12, textAlign: 'center'}}>Edit the message before sending. Your conversation stays here.</Text>
  </View>
}

import {Text, View} from 'react-native'
import {type Conversation, type Snapshot} from '../conversation.ts'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'

export function ConversationWelcome({state, conversation}: {state: Snapshot; conversation: Conversation}) {
  const {color} = useTheme(), agent = state.agent
  if (state.status === 'connecting' || state.selecting) return null
  if (!agent?.conversation) return <Text style={{color: color.secondary, textAlign: 'center', padding: 24}}>{agent ? 'View this agent’s result in Activity.' : 'Open an agent to begin.'}</Text>
  const disabled = !agent.available || state.status !== 'connected' || !!state.draft.text || !!state.draft.attachments.length || !!state.pending
  if (!agent.welcome?.text && !agent.welcome?.suggestions?.length) return null
  return <View testID="conversation-welcome" style={{width: '100%', alignItems: 'center', paddingVertical: 48}}>
    <View testID="conversation-welcome-content" style={{width: '100%', maxWidth: 560, gap: 20, alignItems: 'center'}}>
    {!!agent.welcome.text && <Text style={{color: color.ink, fontSize: 22, lineHeight: 32, textAlign: 'center'}}>{agent.welcome.text}</Text>}
    {!!agent.welcome.suggestions?.length && <View style={{flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8}}>
      {agent.welcome.suggestions.map(text => <View key={text} style={{maxWidth: '100%', borderWidth: 1, borderColor: color.border, borderRadius: 16, backgroundColor: color.surface}}>
        <Button label={text} disabled={disabled} onPress={() => {
          const current = conversation.snapshot()
          if (!current.draft.text && !current.draft.attachments.length && !current.pending) void conversation.edit({...current.draft, text})
        }} />
      </View>)}
    </View>}
    </View>
  </View>
}

import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {type Conversation, type Snapshot} from '../conversation.ts'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'

export function ConversationWelcome({state, conversation}: {state: Snapshot; conversation: Conversation}) {
  const {color, scaled, radius} = useStyle(), agent = state.agent
  if (state.status === 'connecting' || state.selecting) return null
  if (!agent?.conversation) return <Text style={{color: color.secondary, textAlign: 'center', padding: scaled(24)}}>{agent ? 'View this agent’s result in Activity.' : 'Open an agent to begin.'}</Text>
  // Suggestions stay while the person types and leave only once a message is
  // sent; choosing one puts its text in the composer.
  const suggestions = agent.welcome?.suggestions ?? []
  const hidden = !!state.pending
  const disabled = !agent.available || state.status !== 'connected'
  const welcome = agent.welcome
  if (!welcome?.text && !suggestions.length) return agent.description ? <View testID="conversation-start" style={{width: '100%', alignItems: 'center', paddingVertical: scaled(48)}}>
    <Text style={{width: '100%', maxWidth: scaled(560), color: color.ink, fontSize: scaled(22), lineHeight: scaled(32), textAlign: 'center'}}>{agent.description}</Text>
  </View> : null
  return <View testID="conversation-welcome" style={{width: '100%', alignItems: 'center', paddingVertical: scaled(48)}}>
    <View testID="conversation-welcome-content" style={{width: '100%', maxWidth: scaled(560), gap: scaled(20), alignItems: 'center'}}>
    {!!welcome?.text && <Text style={{color: color.ink, fontSize: scaled(22), lineHeight: scaled(32), textAlign: 'center'}}>{welcome.text}</Text>}
    {!!suggestions.length && <View aria-hidden={hidden} pointerEvents={hidden ? 'none' : 'auto'} style={{flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: scaled(8),
      opacity: hidden ? 0 : 1}}>
      {suggestions.map(text => <View key={text} style={{maxWidth: '100%', borderWidth: 1, borderColor: color.border, borderRadius: radius(16), backgroundColor: color.surface}}>
        <Button label={text} disabled={disabled} onPress={() => {
          const current = conversation.snapshot()
          if (!current.pending) void conversation.edit({...current.draft, text})
        }} />
      </View>)}
    </View>}
    </View>
  </View>
}

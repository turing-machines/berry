import {Text, View} from 'react-native'
import {type Conversation, type Snapshot} from '../conversation.ts'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'

export function ConversationWelcome({state, conversation}: {state: Snapshot; conversation: Conversation}) {
  const {color} = useTheme(), agent = state.agent
  if (state.status === 'connecting' || state.selecting) return null
  if (!agent?.conversation) return <Text style={{color: color.secondary, textAlign: 'center', padding: 24}}>{agent ? 'View this agent’s result in Activity.' : 'Open an agent to begin.'}</Text>
  // A chosen suggestion is only a draft: another suggestion may replace it, typed text may not.
  const suggestions = agent.welcome?.suggestions ?? []
  const replaceable = (draft: Snapshot['draft']) => !draft.attachments.length && (!draft.text || suggestions.includes(draft.text))
  // Typed text owns the composer: suggestions fade out instead of standing by disabled.
  const hidden = !replaceable(state.draft) || !!state.pending
  const disabled = hidden || !agent.available || state.status !== 'connected'
  const welcome = agent.welcome
  if (!welcome?.text && !suggestions.length) return agent.description ? <View testID="conversation-start" style={{width: '100%', alignItems: 'center', paddingVertical: 48}}>
    <Text style={{width: '100%', maxWidth: 560, color: color.ink, fontSize: 22, lineHeight: 32, textAlign: 'center'}}>{agent.description}</Text>
  </View> : null
  return <View testID="conversation-welcome" style={{width: '100%', alignItems: 'center', paddingVertical: 48}}>
    <View testID="conversation-welcome-content" style={{width: '100%', maxWidth: 560, gap: 20, alignItems: 'center'}}>
    {!!welcome?.text && <Text style={{color: color.ink, fontSize: 22, lineHeight: 32, textAlign: 'center'}}>{welcome.text}</Text>}
    {!!suggestions.length && <View aria-hidden={hidden} pointerEvents={hidden ? 'none' : 'auto'} style={{flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8,
      opacity: hidden ? 0 : 1, ...{transitionProperty: 'opacity', transitionDuration: '200ms'} as object}}>
      {suggestions.map(text => <View key={text} style={{maxWidth: '100%', borderWidth: 1, borderColor: color.border, borderRadius: 16, backgroundColor: color.surface}}>
        <Button label={text} disabled={disabled} onPress={() => {
          const current = conversation.snapshot()
          if (replaceable(current.draft) && !current.pending) void conversation.edit({...current.draft, text})
        }} />
      </View>)}
    </View>}
    </View>
  </View>
}

import {Pressable, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {Api, ThreadView} from '../../../shared/api.ts'
import type {ThreadAnswer, ThreadCard} from '../conversation.ts'
import type {MediaPart} from './attachments.tsx'
import {useStyle} from '../ui/style.tsx'
import {ReferenceChip} from '../ui/reference-chip.tsx'
import {Details} from '../ui/collection.tsx'
import {threadStatus} from '../presentation.ts'
import {useOpenedReferences} from '../ui-appearance.ts'
import {AgentIcon} from './agent-icon.tsx'
import {Message} from './message.tsx'
import {Value} from './value.tsx'

// Work this conversation handed over, where it was handed over: the thread or
// session it went to, the request it carries and that thread's state as the
// session listing reports it now. A card whose thread is open beside the
// conversation is marked, as a selected thread is in a chat app.
export function ThreadCardView({card, thread, open}: {card: ThreadCard; thread: ThreadView | undefined; open?: (() => void) | undefined}) {
  const style = useStyle(), opened = useOpenedReferences()
  return <View style={{maxWidth: style.scaled(420), width: '100%'}}>
    <ReferenceChip look={style} title={card.title} detail={card.request} testID="thread-card"
      status={thread && threadStatus(thread)} at={thread?.updatedAt}
      selected={opened.some(item => item.kind === 'thread' && item.id === card.thread)}
      hint='Opens it beside the conversation'
      icon={<AgentIcon name={card.title} icons={thread?.icons} size={28} />} onOpen={() => open?.()} />
  </View>
}

// What a thread sent back: its answer, or how it ended. It names the thread it
// came from, which it opens, and is never the person's own message.
export function ThreadAnswerView({answer, title, open, onOpen, api}: {answer: ThreadAnswer; title: string
  open?: (() => void) | undefined; onOpen(parts: readonly MediaPart[], index: number): void; api: Api}) {
  const {color, scaled, font} = useStyle()
  const ended = answer.status && threadStatus({status: 'terminated', outcome: {status: answer.status, content: answer.content},
    waitingInput: false, conversation: true, available: true})
  return <View testID="thread-answer" style={{width: '100%', minWidth: 0, gap: scaled(4)}}>
    <Pressable accessibilityRole="link" accessibilityLabel={`Open ${title}`} disabled={!open} onPress={() => open?.()}
      style={({pressed}) => ({alignSelf: 'flex-start', opacity: pressed ? 0.6 : 1})}>
      <Text numberOfLines={1} style={{color: ended?.problem ? color.danger : color.secondary, fontSize: scaled(12), fontWeight: font.weight.semibold}}>
        {ended ? `${title} · ${ended.label}` : title}{open ? ' ›' : ''}</Text>
    </Pressable>
    {!ended ? <Message value={answer.content} mine={false} onOpen={onOpen} api={api} />
      : answer.content !== null && <Details label="Result"><Value value={answer.content} /></Details>}
  </View>
}

import type {ReactElement, Ref} from 'react'
import type {Conversation, MessageView, Snapshot} from '../conversation.ts'

export type ConversationListHandle = {remember(): void; latest(): Promise<void>}
export type ConversationListProps = {
  ref: Ref<ConversationListHandle>
  conversation: Conversation
  state: Snapshot
  inset: number
  header: ReactElement | null
  footer: ReactElement
  empty: ReactElement
  renderItem(message: MessageView, index: number): ReactElement
  onAtBottom(value: boolean): void
}

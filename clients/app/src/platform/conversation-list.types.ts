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
  renderItem(message: MessageView): ReactElement
  // Everything besides the message itself that decides its row: a row draws
  // again only when its message or this revision changes.
  revision(message: MessageView): string
  onAtBottom(value: boolean): void
}

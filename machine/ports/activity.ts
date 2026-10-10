import {hasKeys, isObject} from '../../utils/object.ts'

// Root conversation intent, recorded in its ordinary Port. Advisory presentation
// only: Control still owns execution status, cancellation and operation outcomes.
export type ConversationActivity = Readonly<{type: 'conversation.activity'; state: 'preparing' | 'responding' | 'waiting'}>
export function readConversationActivity(value: unknown): ConversationActivity | undefined {
  return isObject(value) && hasKeys(value, ['type', 'state']) && value.type === 'conversation.activity'
    && ['preparing', 'responding', 'waiting'].includes(String(value.state)) ? value as ConversationActivity : undefined
}

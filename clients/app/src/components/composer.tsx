import { useCallback, useRef, useState } from 'react'
import {ActivityIndicator, Platform, Pressable, ScrollView, View, type TextStyle} from 'react-native'
import {Text, TextInput} from '../ui/text.tsx'
import { canSend, conversationWorking, unsupportedAttachments, type Conversation, type Snapshot } from '../conversation.ts'
import type { Environment, PickedFile } from '../platform/contracts.ts'
import { useStyle } from '../ui/style.tsx'
import { Button } from '../ui/button.tsx'
import { ComposerStrip } from './attachments.tsx'
import {QuoteBubble} from './reply.tsx'
import {Details} from '../ui/collection.tsx'
import {attachmentBytes, inlineAttachment, inlined} from '../attachment.ts'

export type Attachments = ReturnType<typeof useAttachments>

// The draft gains attachments one way, whether files are picked, dropped or
// dragged from the workspace: one addition after another, in order, small files
// inline and the rest retained first, within the message's allowance. Every
// addition ends visibly: its files are in the draft, or the composer says why
// they are not. The draft belongs to its conversation thread.
export function useAttachments(conversation: Conversation) {
  const [adding, setAdding] = useState(false), [error, setError] = useState(''), [transfer, setTransfer] = useState('')
  const queue = useRef<Promise<void>>(Promise.resolve()), waiting = useRef(0)
  const add = useCallback((source: () => Promise<readonly PickedFile[]>) => {
    waiting.current++; setAdding(true)
    const run = async () => {
      setError('')
      const {threadId, agentId} = conversation.snapshot()
      const same = () => {const now = conversation.snapshot(); return now.status !== 'closed' && now.threadId === threadId && now.agentId === agentId}
      const picked = await source()
      try {
        let inline = conversation.snapshot().draft.attachments.reduce((size, part) => size + ('raw' in part ? attachmentBytes(part) : 0), 0)
        for (const {file, filename, annotation} of picked) {
          const small = inlined(file, inline)
          setTransfer(`${small ? 'Reading' : 'Uploading'} ${filename}…`)
          const part = small ? await inlineAttachment(file, filename) : await conversation.retainAttachment(file, filename)
          if (small) inline += file.size
          if (!same()) throw new Error(`Another conversation is open now; ${filename} was not attached.`)
          const current = conversation.snapshot()
          await conversation.edit({...current.draft, attachments: [...current.draft.attachments, annotation ? {...part, annotation} : part]})
        }
      } finally {for (const file of picked) file.release?.()}
    }
    const next = queue.current.then(run).catch(error => setError(error instanceof Error ? error.message : 'Could not attach files'))
      .finally(() => {if (--waiting.current === 0) {setAdding(false); setTransfer('')}})
    queue.current = next
    return next
  }, [conversation])
  return {add, adding, error, transfer}
}

export function Composer({ conversation, state, environment, attachments, onHeight, newConversation, manage }: {
  conversation: Conversation; state: Snapshot; environment: Environment; attachments: Attachments; onHeight(height: number): void
  newConversation?: (() => void) | undefined; manage?: (() => void) | undefined
}) {
  const { color, scaled, radius, shadow } = useStyle()
  const {adding: picking, error, transfer} = attachments
  const input = useRef<TextInput>(null)
  const busy = conversationWorking(state)
  const editable = !!state.machineId && state.status !== 'closed' && !state.selecting
  const agent = state.agent
  const prefix = /^\/([^\s]*)$/u.exec(state.draft.text)?.[1]
  const commands = editable && !conversation.hasNewer && prefix !== undefined
    ? (state.commands ?? []).filter(command => command.name.toLowerCase().startsWith(prefix.toLowerCase())).slice(0, 8) : []
  const unsupported = unsupportedAttachments(state, state.draft.attachments)
  const sendable = !picking && canSend(state, state.draft)
  const attach = () => attachments.add(() => environment.pick())
  // An opaque band ends the feed at the composer. On web it stops before the
  // list's scrollbar, which stays reachable down to the end of the feed.
  const scrollbar = Platform.OS === 'web' ? 8 : 0
  return <View onLayout={event => onHeight(event.nativeEvent.layout.height)} style={{ position: 'absolute', bottom: 0, left: 0, right: scrollbar, alignItems: 'center',
    paddingLeft: scaled(16) + scrollbar, paddingRight: scaled(16), paddingBottom: scaled(14), backgroundColor: color.ground, pointerEvents: 'box-none' }}>
    {/* A drafted reply shows the bubble it answers, which the composer overlaps. */}
    {state.draft.reply && <View testID="draft-reply" style={{ width: '100%', maxWidth: scaled(760), paddingHorizontal: scaled(14) }}>
      <QuoteBubble reply={state.draft.reply} align="flex-start" remove={() => {const {reply: _reply, ...draft} = conversation.snapshot().draft; void conversation.edit(draft)}} />
    </View>}
    <View {...{dataSet: {composer: ''}}} style={{ width: '100%', maxWidth: scaled(760), backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, borderRadius: radius(18),
      paddingHorizontal: scaled(10), paddingVertical: scaled(7), gap: scaled(6), boxShadow: shadow(5, 16), zIndex: 1 }}>
      {!!state.settings?.notice && <View style={{padding: scaled(8), gap: scaled(8)}}>
        <Text accessibilityRole="alert" style={{color: color.secondary, fontSize: scaled(13), lineHeight: scaled(19)}}>{state.settings.notice}</Text>
        {state.settings.recovery === 'reconnect-session' && <Button label="Reconnect selected session" icon="refresh" disabled={state.sending || !!state.pending} onPress={() => {void conversation.reconnectSession()}} />}
        {state.settings.recovery === 'restart-session' && <Button label="Continue here" icon="refresh"
          disabled={state.status !== 'connected' || !!state.selecting || state.sending || !!state.pending}
          onPress={() => {void conversation.restartSession()}} />}
        {state.settings.recovery === 'new-conversation' && newConversation && <Button label="Continue in a new conversation" icon="add"
          disabled={state.status !== 'connected' || !!state.selecting || state.sending} onPress={newConversation} />}
        {['agent-settings', 'blocked-session', 'reconnect-session'].includes(state.settings.recovery ?? '') && manage && <Button label="Review agent connection" icon="options"
          disabled={state.status !== 'connected' || !!state.selecting || state.sending} onPress={manage} />}
      </View>}
      <ComposerStrip parts={state.draft.attachments} onRemove={index => { void conversation.edit({ ...state.draft, attachments: state.draft.attachments.filter((_, i) => i !== index) }) }} />
      {!!commands.length && <ScrollView accessibilityLabel="Suggested commands" keyboardShouldPersistTaps="handled"
        style={{maxHeight: scaled(220)}} contentContainerStyle={{gap: scaled(2), padding: scaled(4)}}>
        {commands.map(command => <Pressable key={command.name} accessibilityRole="button" accessibilityLabel={'Use /' + command.name}
          style={({pressed}) => ({padding: scaled(8), borderRadius: radius(8), backgroundColor: pressed ? color.border : 'transparent'})}
          onPress={() => {void conversation.edit({...conversation.snapshot().draft, text: '/' + command.name + ' '}); input.current?.focus()}}>
          <Text style={{color: color.ink, fontSize: scaled(13)}}>/{command.name}{command.hint ? ' · ' + command.hint : ''}</Text>
          {!!command.description && <Text numberOfLines={2} style={{color: color.muted, fontSize: scaled(12)}}>{command.description}</Text>}
        </Pressable>)}
      </ScrollView>}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: scaled(6) }}>
        {picking ? <ActivityIndicator color={color.secondary} style={{ width: scaled(44), height: scaled(44) }} /> : <Button label="Attach files" icon="add" compact onPress={() => { void attach() }} disabled={!editable} />}
        <TextInput ref={input} accessibilityLabel="Message" editable={editable} multiline value={state.draft.text}
          onChangeText={text => { void conversation.edit({ ...state.draft, text }) }}
          onKeyPress={event => {
            const key = event.nativeEvent as { key?: string; shiftKey?: boolean; isComposing?: boolean }
            if (Platform.OS === 'web' && key.key === 'Enter' && !key.shiftKey && !key.isComposing) { event.preventDefault(); if (sendable) void conversation.send() }
          }} placeholder="Message" placeholderTextColor={color.muted}
          style={[{ flex: 1, minWidth: 0, minHeight: scaled(44), maxHeight: scaled(148), fontSize: scaled(15), lineHeight: scaled(21), color: color.ink, paddingHorizontal: scaled(8), paddingVertical: scaled(11), backgroundColor: 'transparent' },
            Platform.OS === 'web' ? { fieldSizing: 'content' } as TextStyle : {}]} />
        {busy && <Button label="Stop response" icon="stop" compact primary onPress={() => { void conversation.stop() }} />}
        {/* Send appears with something to send, as in Messages. */}
        {(!!state.draft.text.trim() || !!state.draft.attachments.length || !!state.draft.reply) && <Button label="Send" icon="send" compact primary disabled={!sendable} onPress={() => { void conversation.send() }} />}
      </View>
      {!!transfer && <Text accessibilityLiveRegion="polite" style={{color: color.muted, fontSize: scaled(13), paddingHorizontal: scaled(8)}}>{transfer}</Text>}
      {!!state.draft.attachments.length && <Text style={{ color: color.muted, fontSize: scaled(13), paddingHorizontal: scaled(8) }}>Up to 100 MiB of attachments per message. Large files and videos are saved for agent tools.</Text>}
      {!!unsupported && <Text accessibilityRole="alert" style={{color: color.danger, fontSize: scaled(13), paddingHorizontal: scaled(8)}}>This agent does not accept one of these attachment types. Remove it before sending.</Text>}
      {agent?.preparing && <Text accessibilityLiveRegion="polite" style={{color: color.secondary, fontSize: scaled(13), paddingHorizontal: scaled(8)}}>Starting this agent. You can keep reading and write your message.</Text>}
      {!!agent && 'closed' in agent && agent.closed && !agent.reason && <Text style={{color: color.secondary, fontSize: scaled(13), paddingHorizontal: scaled(8)}}>This thread is closed. Its history is saved.</Text>}
      {!!agent?.reason && <View style={{paddingHorizontal: scaled(8), gap: scaled(2)}}>
        <Text style={{color: color.secondary, fontSize: scaled(13)}}>{!agent.available
          ? 'This agent is unavailable right now. Your conversation is saved and continues when the agent is available again.'
          : 'acceptsInput' in agent && !agent.acceptsInput ? 'This work has ended. Its history is saved.' : 'Some tools need attention. You can review them in agent settings.'}</Text>
        <Details><Text selectable style={{color: color.secondary, fontSize: scaled(12)}}>{agent.reason}</Text></Details>
      </View>}
      {!!error && <Text accessibilityRole="alert" style={{ color: color.danger, fontSize: scaled(13) }}>{error}</Text>}
    </View>
  </View>
}

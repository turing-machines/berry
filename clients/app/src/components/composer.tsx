import { useRef, useState } from 'react'
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, TextInput, View, type TextStyle } from 'react-native'
import { conversationWorking, type Conversation, type Snapshot } from '../conversation.ts'
import type { Environment } from '../platform/contracts.ts'
import { useTheme } from '../ui/theme.tsx'
import { Button } from '../ui/button.tsx'
import { ComposerStrip } from './attachments.tsx'
import {Details} from '../ui/collection.tsx'
import {SessionSettings} from './conversation-settings.tsx'
import {modality} from '../../../../machine/ports/content.ts'
import {MediaType} from '../../../../utils/media-type.ts'
import {attachmentAllowance, attachmentBytes, inlineAttachment, inlineAttachmentLimit} from '../attachment.ts'

export function Composer({ conversation, state, environment, onHeight, newConversation, manage }: {
  conversation: Conversation; state: Snapshot; environment: Environment; onHeight(height: number): void
  newConversation?: (() => void) | undefined; manage?: (() => void) | undefined
}) {
  const { color } = useTheme()
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState('')
  const [transfer, setTransfer] = useState('')
  const pickingRef = useRef(false)
  const input = useRef<TextInput>(null)
  const busy = conversationWorking(state)
  const editable = !!state.machineId && state.status !== 'closed' && !state.selecting
  const agent = state.agent
  const prefix = /^\/([^\s]*)$/u.exec(state.draft.text)?.[1]
  const commands = editable && !conversation.hasNewer && prefix !== undefined
    ? (state.commands ?? []).filter(command => command.name.toLowerCase().startsWith(prefix.toLowerCase())).slice(0, 8) : []
  const unsupported = state.settings?.revision && state.draft.attachments.some(part => {
    if ('file' in part) return false
    const kind = modality(part)
    if ('raw' in part && kind !== 'image' && kind !== 'audio' && new MediaType(part.mediaType).textual
      && state.settings!.attachments.includes('text-file')) return false
    return !state.settings!.attachments.includes('url' in part ? 'link' : kind === 'image' || kind === 'audio' ? kind : 'file')
  })
  const canSend = editable && state.status === 'connected' && agent?.conversation && agent.available
    && state.settings?.recovery !== 'new-conversation'
    && state.settings?.recovery !== 'restart-session'
    && state.settings?.recovery !== 'reconnect-session'
    && state.settings?.recovery !== 'blocked-session'
    && (!('acceptsInput' in agent) || agent.acceptsInput) && !unsupported && !picking && !state.pending && !state.sending && (!!state.draft.text.trim() || !!state.draft.attachments.length)
  const attach = async () => {
    if (pickingRef.current) return
    pickingRef.current = true; setPicking(true); setError('')
    const executionId = conversation.snapshot().executionId
    const agentId = conversation.snapshot().agentId
    try {
      const picked = await environment.pick(attachmentAllowance(conversation.snapshot().draft.attachments))
      try {
        let inline = conversation.snapshot().draft.attachments.reduce((size, part) => size + ('raw' in part ? attachmentBytes(part) : 0), 0)
        for (const {file, filename} of picked) {
          const before = conversation.snapshot()
          if (before.status === 'closed' || before.executionId !== executionId || before.agentId !== agentId) return
          attachmentAllowance(before.draft.attachments, file.size)
          const small = file.size + inline <= inlineAttachmentLimit && !file.type.startsWith('video/')
          setTransfer(`${small ? 'Reading' : 'Uploading'} ${filename}…`)
          const part = small ? await inlineAttachment(file, filename) : await conversation.retainAttachment(file, filename)
          if (small) inline += file.size
          const current = conversation.snapshot()
          if (current.status === 'closed' || current.executionId !== executionId || current.agentId !== agentId) return
          await conversation.edit({...current.draft, attachments: [...current.draft.attachments, part]})
        }
      } finally {for (const file of picked) file.release?.()}
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not attach files') }
    finally { pickingRef.current = false; setPicking(false); setTransfer('') }
  }
  // An opaque band ends the feed at the composer. On web it stops before the
  // list's scrollbar, which stays reachable down to the end of the feed.
  const scrollbar = Platform.OS === 'web' ? 8 : 0
  return <View onLayout={event => onHeight(event.nativeEvent.layout.height)} style={{ position: 'absolute', bottom: 0, left: 0, right: scrollbar, alignItems: 'center',
    paddingLeft: 16 + scrollbar, paddingRight: 16, paddingBottom: 14, backgroundColor: color.ground, pointerEvents: 'box-none' }}>
    <View {...{dataSet: {composer: ''}}} style={{ width: '100%', maxWidth: 760, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, borderRadius: 18,
      paddingHorizontal: 10, paddingVertical: 7, gap: 6, boxShadow: `0 5px 16px ${color.shadow}` }}>
      {!!state.settings?.notice && <View style={{padding: 8, gap: 8}}>
        <Text accessibilityRole="alert" style={{color: color.secondary, fontSize: 13, lineHeight: 19}}>{state.settings.notice}</Text>
        {state.settings.recovery === 'reconnect-session' && <Button label="Reconnect selected session" icon="refresh-outline" disabled={state.sending || !!state.pending} onPress={() => {void conversation.reconnectSession()}} />}
        {state.settings.recovery === 'restart-session' && <Button label="Continue here" icon="refresh-outline"
          disabled={state.status !== 'connected' || !!state.selecting || state.sending || !!state.pending}
          onPress={() => {void conversation.restartSession()}} />}
        {state.settings.recovery === 'new-conversation' && newConversation && <Button label="Continue in a new conversation" icon="add-outline"
          disabled={state.status !== 'connected' || !!state.selecting || state.sending} onPress={newConversation} />}
        {['agent-settings', 'blocked-session', 'reconnect-session'].includes(state.settings.recovery ?? '') && manage && <Button label="Review agent connection" icon="options-outline"
          disabled={state.status !== 'connected' || !!state.selecting || state.sending} onPress={manage} />}
      </View>}
      <ComposerStrip parts={state.draft.attachments} onRemove={index => { void conversation.edit({ ...state.draft, attachments: state.draft.attachments.filter((_, i) => i !== index) }) }} />
      {!!commands.length && <ScrollView accessibilityLabel="Suggested commands" keyboardShouldPersistTaps="handled"
        style={{maxHeight: 220}} contentContainerStyle={{gap: 2, padding: 4}}>
        {commands.map(command => <Pressable key={command.name} accessibilityRole="button" accessibilityLabel={'Use /' + command.name}
          style={({pressed}) => ({padding: 8, borderRadius: 8, backgroundColor: pressed ? color.border : 'transparent'})}
          onPress={() => {void conversation.edit({...conversation.snapshot().draft, text: '/' + command.name + ' '}); input.current?.focus()}}>
          <Text style={{color: color.ink, fontSize: 13}}>/{command.name}{command.hint ? ' · ' + command.hint : ''}</Text>
          {!!command.description && <Text numberOfLines={2} style={{color: color.muted, fontSize: 12}}>{command.description}</Text>}
        </Pressable>)}
      </ScrollView>}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 6 }}>
        {picking ? <ActivityIndicator color={color.secondary} style={{ width: 44, height: 44 }} /> : <Button label="Attach files" icon="add" compact onPress={() => { void attach() }} disabled={!editable} />}
        <SessionSettings conversation={conversation} state={state} />
        <TextInput ref={input} accessibilityLabel="Message" editable={editable} multiline value={state.draft.text}
          onChangeText={text => { void conversation.edit({ ...state.draft, text }) }}
          onKeyPress={event => {
            const key = event.nativeEvent as { key?: string; shiftKey?: boolean; isComposing?: boolean }
            if (Platform.OS === 'web' && key.key === 'Enter' && !key.shiftKey && !key.isComposing) { event.preventDefault(); if (canSend) void conversation.send() }
          }} placeholder="Message" placeholderTextColor={color.faint}
          style={[{ flex: 1, minWidth: 0, minHeight: 44, maxHeight: 148, fontSize: 15, lineHeight: 21, color: color.ink, paddingHorizontal: 8, paddingVertical: 11, backgroundColor: 'transparent' },
            Platform.OS === 'web' ? { fieldSizing: 'content' } as TextStyle : {}]} />
        {busy && <Button label="Stop response" icon="stop" compact onPress={() => { void conversation.interrupt() }} />}
        {/* Send appears with something to send, as in Messages. */}
        {(!!state.draft.text.trim() || !!state.draft.attachments.length) && <Button label="Send" icon="arrow-up" compact primary disabled={!canSend} onPress={() => { void conversation.send() }} />}
      </View>
      {!!transfer && <Text accessibilityLiveRegion="polite" style={{color: color.muted, fontSize: 13, paddingHorizontal: 8}}>{transfer}</Text>}
      {!!state.draft.attachments.length && <Text style={{ color: color.muted, fontSize: 13, paddingHorizontal: 8 }}>Up to 100 MiB of attachments per message. Large files and videos are saved for agent tools.</Text>}
      {!!unsupported && <Text accessibilityRole="alert" style={{color: color.danger, fontSize: 13, paddingHorizontal: 8}}>This agent does not accept one of these attachment types. Remove it before sending.</Text>}
      {agent?.preparing && <Text accessibilityLiveRegion="polite" style={{color: color.secondary, fontSize: 13, paddingHorizontal: 8}}>Starting this agent. You can keep reading and write your message.</Text>}
      {!!agent?.reason && <View style={{paddingHorizontal: 8, gap: 2}}>
        <Text style={{color: color.secondary, fontSize: 13}}>{!agent.available
          ? 'This conversation is saved, but its original setup is unavailable. You can still read your history.'
          : 'acceptsInput' in agent && !agent.acceptsInput ? 'This work has ended. Its history is saved.' : 'Some tools need attention. You can review them in agent settings.'}</Text>
        <Details><Text selectable style={{color: color.secondary, fontSize: 12}}>{agent.reason}</Text></Details>
      </View>}
      {!!error && <Text accessibilityRole="alert" style={{ color: color.danger, fontSize: 13 }}>{error}</Text>}
    </View>
  </View>
}

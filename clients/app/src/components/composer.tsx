import { useRef, useState } from 'react'
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, TextInput, View, type TextStyle } from 'react-native'
import { type Conversation, type Snapshot } from '../conversation.ts'
import type { Environment } from '../platform/contracts.ts'
import { useTheme } from '../theme.tsx'
import { Button } from './button.tsx'
import { ComposerStrip } from './attachments.tsx'
import {Details} from './collection.tsx'
import {SessionSettings} from './conversation-settings.tsx'
import {modality} from '../../../../machine/ports/content.ts'
import {MediaType} from '../../../../utils/media-type.ts'

export function Composer({ conversation, state, environment, onHeight }: {
  conversation: Conversation; state: Snapshot; environment: Environment; onHeight(height: number): void
}) {
  const { color } = useTheme()
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState('')
  const pickingRef = useRef(false)
  const input = useRef<TextInput>(null)
  const busy = state.execution?.status === 'running'
  const editable = !!state.machineId && state.status !== 'closed' && !state.selecting
  const agent = state.agent
  const prefix = /^\/([^\s]*)$/u.exec(state.draft.text)?.[1]
  const commands = editable && !conversation.hasNewer && prefix !== undefined
    ? (state.commands ?? []).filter(command => command.name.toLowerCase().startsWith(prefix.toLowerCase())).slice(0, 8) : []
  const unsupported = state.settings?.revision && state.draft.attachments.some(part => {
    const kind = modality(part)
    if ('raw' in part && kind !== 'image' && kind !== 'audio' && new MediaType(part.mediaType).textual
      && state.settings!.attachments.includes('text-file')) return false
    return !state.settings!.attachments.includes('url' in part ? 'link' : kind === 'image' || kind === 'audio' ? kind : 'file')
  })
  const canSend = editable && state.status === 'connected' && agent?.conversation && agent.available
    && (!('acceptsInput' in agent) || agent.acceptsInput) && !unsupported && !picking && !state.pending && !state.sending && (!!state.draft.text.trim() || !!state.draft.attachments.length)
  const attach = async () => {
    if (pickingRef.current) return
    pickingRef.current = true; setPicking(true); setError('')
    const executionId = conversation.snapshot().executionId
    const agentId = conversation.snapshot().agentId
    try {
      const picked = await environment.pick()
      const current = conversation.snapshot()
      if (current.status === 'closed' || current.executionId !== executionId || current.agentId !== agentId) return
      const attachments = [...current.draft.attachments, ...picked]
      if (attachments.reduce((n, part) => n + ('raw' in part ? part.raw.length * 0.75 : 0), 0) > 3 * 1024 * 1024) throw new Error('Attachments must total less than 3 MiB')
      await conversation.edit({ ...current.draft, attachments })
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not attach files') }
    finally { pickingRef.current = false; setPicking(false) }
  }
  return <View onLayout={event => onHeight(event.nativeEvent.layout.height)} style={{ position: 'absolute', bottom: 0, left: 0, right: 0, alignItems: 'center', paddingHorizontal: 16, paddingBottom: 14, pointerEvents: 'box-none' }}>
    <View style={{ width: '100%', maxWidth: 760, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, borderRadius: 18,
      paddingHorizontal: 10, paddingVertical: 7, gap: 6, boxShadow: `0 5px 16px ${color.shadow}` }}>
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
        {busy && <Button label="Stop response" icon="stop" compact onPress={() => { void conversation.cancel() }} />}
        {(!busy || !!state.draft.text.trim() || !!state.draft.attachments.length) && <Button label="Send" icon="arrow-up" compact primary disabled={!canSend} onPress={() => { void conversation.send() }} />}
      </View>
      {!!state.draft.attachments.length && <Text style={{ color: color.muted, fontSize: 13, paddingHorizontal: 8 }}>Up to 3 MiB of attachments. Model support depends on your machine.</Text>}
      {!!unsupported && <Text accessibilityRole="alert" style={{color: color.danger, fontSize: 13, paddingHorizontal: 8}}>This agent does not accept one of these attachment types. Remove it before sending.</Text>}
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

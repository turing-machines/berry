import {Notice} from '../ui/notice.tsx'
import {useSyncExternalStore} from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {Conversation} from '../conversation.ts'
import {Dialog} from '../platform/dialog.tsx'
import {useStyle} from '../ui/style.tsx'
import {SettingRow, SettingsChoices, SettingsGrid, SettingsToggle} from '../ui/settings.tsx'
import {Select} from '../platform/select'

// The conversation's own settings, opened from its menu. They stay readable
// while the agent works and say when they can change.
export function SessionSettings({conversation, close}: {conversation: Conversation; close(): void}) {
  const state = useSyncExternalStore(conversation.subscribe, conversation.snapshot)
  const {color, scaled} = useStyle(), settings = state.settings
  const disabled = !settings?.revision || state.status !== 'connected' || state.sending || !!state.pending || conversation.hasNewer
    || !state.agent?.available || !state.execution?.waitingInput
  return <>
    <Dialog title="Session settings" maxWidth={(settings?.options.length ?? 0) > 3 ? 900 : 520} close={close}>
      <View style={{gap: scaled(4), paddingBottom: scaled(8)}}>
        <Text style={{color: color.secondary, fontSize: scaled(13), lineHeight: scaled(19)}}>Customize this conversation.</Text>
        <Text accessibilityLiveRegion="polite" style={{color: color.muted, fontSize: scaled(12), lineHeight: scaled(18)}}>
          {state.sending || !!state.pending ? 'Updating settings…' : disabled ? 'You can change these when the conversation is ready for your next message.' : 'Changes apply immediately.'}
        </Text>
      </View>
      {!!settings?.notice && <Text accessibilityRole="alert" style={{color: color.danger, fontSize: scaled(13)}}>{settings.notice}</Text>}
      <SettingsGrid>{settings?.options.map(option => <SettingRow key={option.id} compact label={option.name} description={option.description}>
        {option.type === 'boolean' ? <SettingsToggle label={option.name} value={option.value} disabled={disabled}
          change={value => {void conversation.configure(option.id, value)}} />
          : option.choices.length > 0 && option.choices.length <= 3 && option.choices.every(choice => !choice.group && !choice.description)
            && option.choices.reduce((length, choice) => length + choice.name.length, 0) <= 14
            && option.choices.some(choice => choice.value === option.value)
            ? <SettingsChoices value={option.value} disabled={disabled} options={option.choices.map(choice => ({value: choice.value, label: choice.name,
              accessibilityLabel: `${option.name}: ${choice.name}`}))} change={value => {if (value !== option.value) void conversation.configure(option.id, value)}} />
            : <Select label={option.name} value={option.value} options={option.choices} disabled={disabled}
              change={value => {if (value !== option.value) void conversation.configure(option.id, value)}} />}
      </SettingRow>)}</SettingsGrid>
      {!!state.error && <Notice>{state.error}</Notice>}
    </Dialog>
  </>
}

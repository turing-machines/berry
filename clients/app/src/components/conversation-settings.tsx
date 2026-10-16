import {Notice} from '../ui/notice.tsx'
import {useState} from 'react'
import {Text, View} from 'react-native'
import type {Conversation, Snapshot} from '../conversation.ts'
import {Dialog} from '../platform/dialog.tsx'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'
import {SettingRow, SettingsChoices, SettingsGrid, SettingsToggle} from '../ui/settings.tsx'
import {Select} from '../platform/select'

export function SessionSettings({conversation, state}: {conversation: Conversation; state: Snapshot}) {
  const {color} = useTheme(), [open, setOpen] = useState(false), settings = state.settings
  const disabled = !settings?.revision || state.status !== 'connected' || state.sending || !!state.pending || conversation.hasNewer
    || !state.agent?.available || !state.execution?.waitingInput
  return <>
    {/* Settings stay reachable while the agent works; the dialog says when they can change. */}
    {!!settings?.options.length && <Button label="Session settings" icon="options-outline" compact onPress={() => setOpen(true)} />}
    {open && <Dialog title="Session settings" maxWidth={(settings?.options.length ?? 0) > 3 ? 900 : 520} close={() => setOpen(false)}>
      <View style={{gap: 4, paddingBottom: 8}}>
        <Text style={{color: color.secondary, fontSize: 13, lineHeight: 19}}>Customize this conversation.</Text>
        <Text accessibilityLiveRegion="polite" style={{color: color.muted, fontSize: 12, lineHeight: 18}}>
          {state.sending || !!state.pending ? 'Updating settings…' : disabled ? 'You can change these when the conversation is ready for your next message.' : 'Changes apply immediately.'}
        </Text>
      </View>
      {!!settings?.notice && <Text accessibilityRole="alert" style={{color: color.danger, fontSize: 13}}>{settings.notice}</Text>}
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
    </Dialog>}
  </>
}

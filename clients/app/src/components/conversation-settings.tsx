import {useState} from 'react'
import {Text, View} from 'react-native'
import type {Conversation, Snapshot} from '../conversation.ts'
import {Dialog} from '../platform/dialog.tsx'
import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'

export function SessionSettings({conversation, state}: {conversation: Conversation; state: Snapshot}) {
  const {color} = useTheme(), [open, setOpen] = useState(false), settings = state.settings
  const disabled = !settings?.revision || state.status !== 'connected' || state.sending || !!state.pending || conversation.hasNewer
    || !state.agent?.available || !state.execution?.waitingInput
  return <>
    {!!settings?.options.length && <Button label="Session settings" icon="options-outline" compact disabled={disabled} onPress={() => setOpen(true)} />}
    {open && <Dialog title="Session settings" close={() => setOpen(false)}>
      <Text style={{color: color.secondary, fontSize: 13}}>Provided by this agent. Changes apply to this conversation.</Text>
      {!!settings?.notice && <Text accessibilityRole="alert" style={{color: color.danger, fontSize: 13}}>{settings.notice}</Text>}
      {!settings?.revision && !settings?.notice && <Text style={{color: color.muted}}>Waiting for current settings…</Text>}
      {settings?.options.map(option => <View key={option.id} style={{gap: 8, paddingVertical: 10}}>
        <Text accessibilityRole="header" style={{color: color.ink, fontWeight: '600', fontSize: 15}}>{option.name}</Text>
        {!!option.description && <Text style={{color: color.secondary, fontSize: 13}}>{option.description}</Text>}
        {option.type === 'boolean' ? <View style={{alignItems: 'flex-start'}}>
          <Button label={option.value ? 'On' : 'Off'} accessibilityLabel={`${option.name}: ${option.value ? 'On' : 'Off'}`}
            selected={option.value} disabled={disabled} onPress={() => {void conversation.configure(option.id, !option.value)}} />
        </View> : <View style={{gap: 6}}>
          {!option.choices.some(choice => choice.value === option.value) && <Text style={{color: color.secondary}}>Current: {option.value}</Text>}
          {option.choices.map((choice, index) => <View key={choice.value} style={{gap: 6}}>
          {choice.group && choice.group !== option.choices[index - 1]?.group && <Text style={{color: color.muted, fontSize: 12}}>{choice.group}</Text>}
          <Button label={choice.name} accessibilityLabel={`${option.name}: ${choice.name}${option.value === choice.value ? ' (selected)' : ''}`}
            {...(option.value === choice.value ? {icon: 'checkmark' as const} : {})} selected={option.value === choice.value}
            disabled={disabled || option.value === choice.value} onPress={() => {void conversation.configure(option.id, choice.value)}} />
          {!!choice.description && <Text style={{color: color.secondary, fontSize: 13}}>{choice.description}</Text>}
        </View>)}</View>}
      </View>)}
      {!!state.error && <Text accessibilityRole="alert" style={{color: color.danger}}>{state.error}</Text>}
    </Dialog>}
  </>
}

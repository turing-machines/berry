import {useEffect, useMemo, useSyncExternalStore} from 'react'
import {Text, View} from 'react-native'
import type {Api} from '../../../shared/api.ts'
import {ConversationAccess} from '../../../shared/conversation-access.ts'
import {useTheme} from '../ui/theme.tsx'
import {PermissionList} from './permission-list.tsx'
import {Button} from '../ui/button.tsx'

// This static presentation does not require a UI resource, catalog, publication
// or model. The inline catalog uses the same observation and command contract.
export function ConversationAccessView({api, instanceId, machineId, generation}: {
  api: Api; instanceId: string; machineId: string; generation: number
}) {
  const {color} = useTheme()
  const access = useMemo(() => new ConversationAccess({
    read: signal => api.conversationSettings(instanceId, signal),
    select: (version, permissions, signal) => api.configureConversation(instanceId, version, permissions, signal, {machineId, generation}),
  }), [api, instanceId, machineId, generation])
  const {settings, pending, busy, error} = useSyncExternalStore(access.subscribe, access.snapshot)
  useEffect(() => access.open(), [access])
  return <View style={{gap: 12}}>
    <Text style={{color: color.secondary}}>These permissions apply to every existing and future instance of this agent. Work already in progress keeps its accepted permissions.</Text>
    {!settings && !error && <Text accessibilityLiveRegion="polite" style={{color: color.secondary}}>Loading current access…</Text>}
    {settings && <>
      <PermissionList items={settings.choices} selected={pending ?? settings.permissions} disabled={busy || !!error}
        disabledFor={tool => !tool.available && !settings.permissions.includes(tool.id)}
        change={id => {void access.choose(id, !settings.permissions.includes(id))}} />
      <Text accessibilityLiveRegion="polite" style={{color: color.secondary}}>{busy ? 'Applying access…'
        : settings.status === 'pending' ? 'Saved. Applies after the current response finishes.'
        : settings.status === 'unavailable' ? settings.reason || 'Selected access is unavailable.' : 'Current access is applied.'}</Text>
    </>}
    {!!error && <View accessibilityRole="alert"><Text style={{color: color.danger}}>{error}</Text>
      <Button label="Read current access" disabled={busy} onPress={() => {void access.refresh()}} /></View>}
  </View>
}

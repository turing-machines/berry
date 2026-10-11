import {useEffect, useMemo, useSyncExternalStore} from 'react'
import {ScrollView, Text, View} from 'react-native'
import type {Api} from '../../../shared/api.ts'
import {ConversationAccess} from '../../../shared/conversation-access.ts'
import {useTheme} from '../ui/theme.tsx'
import {Checkbox} from '../platform/checkbox'
import {Button} from '../ui/button.tsx'
import {Details} from '../ui/collection.tsx'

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
    <Text style={{color: color.secondary}}>Changes apply to this conversation. Existing work and messages stay here.</Text>
    {!settings && !error && <Text accessibilityLiveRegion="polite" style={{color: color.secondary}}>Loading current access…</Text>}
    {settings && <>
      <ScrollView style={{maxHeight: 400}} contentContainerStyle={{gap: 8}}>
        {settings.choices.map(tool => <View key={tool.id} style={{gap: 4}}>
          <Checkbox label={tool.title || tool.id} accessibilityLabel={tool.title || tool.id}
            checked={(pending ?? settings.permissions).includes(tool.id)}
            disabled={busy || !!error || !tool.available && !settings.permissions.includes(tool.id)}
            change={() => {void access.choose(tool.id, !settings.permissions.includes(tool.id))}} />
          {!tool.available && <Text style={{color: color.secondary}}>{tool.reason || 'Unavailable on this machine'}</Text>}
          <Details label={`About ${tool.title || tool.id}`}><Text selectable style={{color: color.secondary}}>{tool.description}</Text></Details>
        </View>)}
      </ScrollView>
      <Text accessibilityLiveRegion="polite" style={{color: color.secondary}}>{busy ? 'Applying access…'
        : settings.status === 'pending' ? 'Saved. Applies after the current response finishes.'
        : settings.status === 'unavailable' ? settings.reason || 'Selected access is unavailable.' : 'Current access is applied.'}</Text>
    </>}
    {!!error && <View accessibilityRole="alert"><Text style={{color: color.danger}}>{error}</Text>
      <Button label="Read current access" disabled={busy} onPress={() => {void access.refresh()}} /></View>}
  </View>
}

import { useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import type { Api } from '../api.ts'
import type { Service } from '../../../../machine/services.ts'
import { SiteView } from '../platform/site'
import { useTheme } from '../theme.tsx'
import { Button } from './button.tsx'
import { useAutoScroll } from '../scroll.ts'

export type ServiceView = Pick<Service, 'id' | 'name' | 'driver' | 'desired' | 'status' | 'reason'> & {
  observation?: {url?: string; stdout?: string; stderr?: string; reason?: string}}

export function ServicePane({service, api, connected, close}: {service: ServiceView | undefined; api: Api; connected: boolean; close(): void}) {
  const {color} = useTheme(), [error, setError] = useState(''), [stopping, setStopping] = useState(false)
  const {scroll} = useAutoScroll(service?.id)
  if (!service) return <Text style={{color: color.muted, padding: 24}}>Loading service…</Text>
  const observation = service.observation
  const url = observation?.url
  const stop = async () => {
    setStopping(true); setError('')
    try { await api.resource('services', new AbortController().signal, {id: service.id}) }
    catch (error) { setError(error instanceof Error ? error.message : 'Stop failed') }
    finally { setStopping(false) }
  }
  return <View style={{flex: 1, minWidth: 0}}>
    <View style={{padding: 16, gap: 10, backgroundColor: color.surface, borderBottomWidth: 1, borderColor: color.border}}>
      <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
        <Text style={{color: color.ink, fontWeight: '600'}}>{service.name}</Text>
        <View style={{flexDirection: 'row', gap: 8}}>
          <Button label="Stop service" icon="stop-outline" disabled={!connected || stopping || service.desired === 'stopped'} onPress={() => { void stop() }} />
          <Button label="Close view" icon="close-outline" onPress={close} />
        </View>
      </View>
      <Text style={{color: color.muted, fontSize: 12}}>{connected ? service.status : 'Connecting…'}</Text>
      {!!(error || service.reason || observation?.reason) && <Text style={{color: color.danger}}>{error || service.reason || observation?.reason}</Text>}
    </View>
    {url && service.desired === 'running' ? <SiteView key={url} name={service.name} url={url} /> :
      <ScrollView {...scroll} accessibilityLabel="Service output" contentContainerStyle={{padding: 24, gap: 12}}><Text selectable style={{color: color.secondary}}>{[observation?.stdout, observation?.stderr].filter(Boolean).join('\n') || 'No graphical interface is currently available.'}</Text></ScrollView>}
  </View>
}

import { useEffect, useState } from 'react'
import {ScrollView, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type { Api } from '../../../shared/api.ts'
import type {ServiceView} from '../../../../server/presentation.ts'
import {serviceUnavailable} from '../presentation.ts'
import { SiteView } from '../platform/site'
import { useStyle } from '../ui/style.tsx'
import { Button } from '../ui/button.tsx'
import { useAutoScroll } from '../scroll.ts'
import {WorkArea} from './work-area.tsx'
import {displayName} from '../ui/collection.tsx'

export type {ServiceView} from '../../../../server/presentation.ts'

export function ServicePane({service, api, connected, close}: {service: ServiceView | undefined; api: Api; connected: boolean; close(): void}) {
  const {color, scaled} = useStyle(), [error, setError] = useState(''), [stopping, setStopping] = useState(false)
  if (!service) return <WorkArea title="Service" status="Loading…" close={close}><View /></WorkArea>
  const observation = service.observation
  const stop = async () => {
    setStopping(true); setError('')
    try { await api.resource('services', new AbortController().signal, {id: service.id}) }
    catch (error) { setError(error instanceof Error ? error.message : 'Stop failed') }
    finally { setStopping(false) }
  }
  return <WorkArea title={displayName(service)} status={connected ? service.status : 'Connecting…'} close={close}
    actions={<Button label="Stop service" icon="stop" compact disabled={!connected || stopping || service.desired === 'stopped'} onPress={() => { void stop() }} />}>
    {!!(error || service.reason || observation?.reason) && <Text style={{color: color.danger, padding: scaled(16)}}>{error || service.reason || observation?.reason}</Text>}
    <ServiceContent service={service} api={api} />
  </WorkArea>
}

// A service has the same content in its own view and an explicitly attached
// instance dock. The surrounding WorkArea owns the header and close action.
// The page shows the service as it stands now: it loads again when a new
// process serves it and, through revision, when work that may have changed its
// files ends. A site served from the workspace keeps its URL while the builder
// rewrites it, so the URL alone left the person looking at the old page.
export function ServiceContent({service, api, revision = 0}: {service: ServiceView; api: Api; revision?: number}) {
  const {color, scaled, font} = useStyle(), {scroll} = useAutoScroll(service.id)
  const observation = service.observation
  const remote = !!api.connection.hosted && service.endpoint === 'http' && service.incarnation !== undefined && !serviceUnavailable(service, true)
  const identity = service.id + '/' + service.incarnation
  const [access, setAccess] = useState<{identity: string; url?: string; error?: string}>()
  useEffect(() => {
    if (!remote) return
    const cancel = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const open = async () => {
      try {
        const granted = await api.serviceAccess(service.id, service.incarnation!, cancel.signal)
        if (cancel.signal.aborted) return
        setAccess({identity, url: granted.url})
        // Renew browser custody without reloading the document or its form state.
        timer = setTimeout(() => {void open()}, Math.max(1000, granted.expiresAt - Date.now() - 60_000))
      } catch (error) {
        if (!cancel.signal.aborted) setAccess({identity, error: error instanceof Error ? error.message : 'Application access is unavailable'})
      }
    }
    void open()
    return () => {cancel.abort(); clearTimeout(timer)}
  }, [api, remote, identity, service.id, service.incarnation])
  const current = access?.identity === identity ? access : undefined
  const url = remote ? current?.url : observation?.url
  const reason = remote ? current?.error ?? (url ? undefined : 'Opening private application…') : serviceUnavailable(service, api.sameHost)
  return url && !reason
    ? <SiteView key={`${url} ${service.incarnation} ${revision}`} name={service.name} url={url} />
    : <ScrollView {...scroll} accessibilityLabel="Service output" contentContainerStyle={{padding: scaled(24), gap: scaled(12)}}>
      {!!observation?.presentation && !!reason && <Text accessibilityRole="alert" style={{color: color.muted}}>{reason}</Text>}
      <Text selectable style={{color: color.secondary, ...(observation?.screen ? {fontFamily: font.mono} : {})}}>{[service.reason, observation?.reason, observation?.stdout, observation?.stderr, observation?.screen?.lines.join('\n')].filter(Boolean).join('\n') || 'No graphical interface is currently available.'}</Text>
    </ScrollView>
}

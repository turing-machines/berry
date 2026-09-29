import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import type { SurfaceReference } from '../../../../machine/ui/content.ts'
import type { Api } from '../api.ts'
import { SiteView } from '../platform/site'
import { useTheme } from '../theme.tsx'
import { Button } from './button.tsx'

export type SurfaceView = SurfaceReference & {title: string; fallback: string; active: boolean; format: string}
export type InterfaceOffer = {root: string; name: string; title: string; fallback: string; target?: string; available: boolean; reason?: string; selection: {id: string; root: string; version: number}}
type Resolved = SurfaceView & {current: boolean; url?: string}

// A retained reference is inert on replay. Only an explicit open mounts code.
// This component has no conversation dependency and owns no application state.
export function Surface({api, source, identity}: {api: Api; source: SurfaceReference; identity(): string}) {
  const {color} = useTheme()
  const [opened, setOpened] = useState(false)
  const [value, setValue] = useState<Resolved>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const mount = identity()
    const controller = new AbortController()
    setValue(previous => {
      if (previous?.surface !== source.surface || previous.revision !== source.revision) return undefined
      const {url: _, ...retained} = previous
      return retained
    }); setError('')
    const release = () => api.resource('ui', new AbortController().signal, {operation: 'unmount', source, mount}).catch(() => {})
    // Let mount acknowledgement settle before releasing it, even if this view
    // disappeared meanwhile. Cancelling observation must not orphan its listener.
    const request = api.resource('ui', opened ? new AbortController().signal : controller.signal,
      {operation: opened ? 'mount' : 'resolve', source, ...(opened ? {mount} : {})})
    void request.then(result => {
      if (!controller.signal.aborted) setValue(result as Resolved)
    }).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'UI is unavailable') })
    return () => { controller.abort(); if (opened) void request.finally(release).catch(() => {}) }
  }, [api, source.surface, source.revision, opened, attempt, identity])
  return <View style={{width: '100%', minWidth: 240, padding: 12, gap: 10, borderWidth: 1, borderColor: color.border, borderRadius: 12}}>
    <Text style={{color: color.ink, fontWeight: '600'}}>{value?.title ?? 'Published interface'}</Text>
    {!!value?.fallback && <Text selectable style={{color: color.secondary}}>{value.fallback}</Text>}
    {!!error && <><Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text><Button label="Retry interface" onPress={() => setAttempt(value => value + 1)} /></>}
    {value && !value.current && <Text style={{color: color.muted}}>Historical revision. Open the current interface in Resources.</Text>}
    {value?.url && <View style={{height: 420}}><SiteView url={value.url} name={value.title} /></View>}
    {value?.current && <Button label={opened ? 'Close interface' : `Open interface: ${value.title}`} icon={opened ? 'close-outline' : 'open-outline'} onPress={() => setOpened(!opened)} />}
  </View>
}

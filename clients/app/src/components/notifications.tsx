import {useEffect, useRef, useState} from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {Api} from '../../../shared/api.ts'
import type {Environment} from '../platform/contracts.ts'
import {useResource} from '../resource.ts'
import {readNotifications} from '../../../../server/observations.ts'

import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {Dialog} from '../platform/dialog'
import {TaskbarItem} from './navigation.tsx'

export function useNotifications(api: Api | undefined, environment: Environment, enabled: boolean) {
  const feed = useResource(api, 'notifications', enabled, readNotifications)
  const attempting = useRef(new Set<string>())
  const [error, setError] = useState('')
  useEffect(() => {attempting.current.clear(); setError('')}, [api, enabled])
  useEffect(() => {
    if (!api || !environment.notify || !enabled) return
    for (const notice of feed.value?.items ?? []) {
      if (notice.dismissed || notice.presentation !== 'pending' || attempting.current.has(notice.id)) continue
      attempting.current.add(notice.id)
      // State claims the attempt before invoking the OS. A lost acknowledgement
      // never triggers a second popup; the durable feed remains the evidence.
      void api.resource('notifications', new AbortController().signal, {id: notice.id, action: 'claim'}).then(async value => {
        const claim = value as {claimed: boolean; title?: string; text?: string}
        if (claim.claimed) await environment.notify!({title: claim.title!, text: claim.text!})
      }).catch(cause => setError(cause instanceof Error ? cause.message : 'Notification presentation failed'))
    }
  }, [api, environment, enabled, feed.value])
  return {...feed, error, unread: feed.value?.items.filter(item => !item.dismissed).length ?? 0}
}

export function Notifications({api, feed}: {api: Api; feed: ReturnType<typeof useNotifications>}) {
  const {color, scaled, radius, font} = useStyle(), [error, setError] = useState(''), [open, setOpen] = useState(false)
  // The bell appears while something is unread; an open center stays until closed.
  if (!feed.unread && !open) return null
  return <View testID="notification-center" style={{flexShrink: 0}}>
    <TaskbarItem label={`${feed.unread} new`} accessibilityLabel="Notifications" icon="notifications" popup="dialog" expanded={open}
      hint={feed.connected ? `${feed.unread} unread notifications` : 'Notifications may be out of date'} onPress={() => setOpen(true)} />
    {open && <Dialog title="Notifications" close={() => setOpen(false)}>
    {!feed.connected && <Text accessibilityRole="alert" style={{color: color.secondary}}>Notifications may be out of date. Waiting for your machine.</Text>}
    {feed.connected && !feed.unread && <Text style={{color: color.secondary}}>No unread notifications.</Text>}
    {(feed.value?.items ?? []).filter(item => !item.dismissed).reverse().map(item => <View key={item.id} style={{padding: scaled(20), gap: scaled(10), borderRadius: radius(16), borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
      <Text selectable style={{color: color.ink, fontWeight: font.weight.semibold}}>{item.title}</Text>
      <Text selectable style={{color: color.ink}}>{item.text}</Text>
      <Text style={{color: color.muted}}>{new Date(item.createdAt).toLocaleString()}</Text>
      <Button label={`Dismiss ${item.title}`} disabled={!feed.connected} onPress={() => {
        setError('')
        void api.resource('notifications', new AbortController().signal, {id: item.id, action: 'dismiss'})
          .catch(cause => setError(cause instanceof Error ? cause.message : 'Dismissal failed'))
      }} />
    </View>)}
    {!!(error || feed.error) && <Text style={{color: color.danger}}>{error || feed.error}</Text>}
    </Dialog>}
  </View>
}

import {useEffect, useRef, useState} from 'react'
import {Pressable, Text, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {Api} from '../../../shared/api.ts'
import type {Environment} from '../platform/contracts.ts'
import {useResource} from '../resource.ts'
import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'
import {Dialog} from '../platform/dialog'

type Notice = {id: string; title: string; text: string; createdAt: number; dismissed: boolean; presentation: 'pending' | 'claimed'}

export function useNotifications(api: Api, environment: Environment, enabled: boolean) {
  const feed = useResource<{items: Notice[]}>(api, 'notifications', enabled)
  const attempting = useRef(new Set<string>())
  const [error, setError] = useState('')
  useEffect(() => {attempting.current.clear(); setError('')}, [api, enabled])
  useEffect(() => {
    if (!environment.notify || !enabled) return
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
  const {color} = useTheme(), [error, setError] = useState(''), [open, setOpen] = useState(false)
  return <View testID="notification-center" style={{padding: 4, alignSelf: 'center', flexShrink: 0}}>
    <Pressable accessibilityRole="button" accessibilityLabel="Notifications" accessibilityState={{expanded: open}}
      accessibilityHint={feed.unread ? `${feed.unread} unread notifications` : feed.connected ? 'No unread notifications' : 'Notifications may be out of date'}
      onPress={() => setOpen(true)} style={({pressed}) => ({width: 44, height: 44, borderRadius: 22,
        alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: color.border,
        backgroundColor: pressed ? color.fill : color.surface, boxShadow: '0 2px 8px rgba(0, 0, 0, 0.10)'})}>
      <Ionicons name="notifications-outline" size={22} color={feed.unread ? color.accent : color.secondary} />
      {!!feed.unread && <View testID="notification-unread" style={{position: 'absolute', top: 9, right: 9,
        width: 9, height: 9, borderRadius: 5, backgroundColor: color.accent, borderWidth: 2, borderColor: color.surface}} />}
    </Pressable>
    {open && <Dialog title="Notifications" close={() => setOpen(false)}>
    {!feed.connected && <Text accessibilityRole="alert" style={{color: color.secondary}}>Notifications may be out of date. Waiting for your machine.</Text>}
    {feed.connected && !feed.unread && <Text style={{color: color.secondary}}>No unread notifications.</Text>}
    {(feed.value?.items ?? []).filter(item => !item.dismissed).reverse().map(item => <View key={item.id} style={{padding: 20, gap: 10, borderRadius: 16, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
      <Text selectable style={{color: color.ink, fontWeight: '600'}}>{item.title}</Text>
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

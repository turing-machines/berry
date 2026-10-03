import {useEffect, useRef, useState} from 'react'
import {ScrollView, Text, View} from 'react-native'
import type {Api} from '../../../shared/api.ts'
import type {Environment} from '../platform/contracts.ts'
import {useResource} from '../resource.ts'
import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'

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
  const {color} = useTheme(), [error, setError] = useState('')
  return <ScrollView style={{flex: 1}} contentContainerStyle={{width: '100%', maxWidth: 760, alignSelf: 'center', padding: 28, gap: 18}}>
    <Text style={{color: color.ink, fontSize: 24, fontWeight: '600'}}>Notifications</Text>
    {!feed.unread && <Text style={{color: color.secondary}}>No unread notifications.</Text>}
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
  </ScrollView>
}

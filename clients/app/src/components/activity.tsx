import { useEffect, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import type { Api, Observation } from '../api.ts'
import { useTheme } from '../theme.tsx'
import { Button } from './button.tsx'
import { activityUsage, activityWait } from '../activity.ts'
import { useAutoScroll } from '../scroll.ts'

// The journal owns call identities and parentage. This view only observes;
// closing or switching it aborts reads without cancelling execution.
export function Activity({api, executionId, close}: {api: Api; executionId: string | undefined; close(): void}) {
  const {color} = useTheme()
  const {scroll} = useAutoScroll(executionId)
  const [view, setView] = useState<Observation>()
  const [error, setError] = useState('')
  useEffect(() => {
    setView(undefined); setError('')
    if (!executionId) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      try {
        const next = await api.calls(executionId, controller.signal)
        if (controller.signal.aborted) return
        setView(next); setError('')
        if (next.outcome) return
      } catch (error) {
        if (controller.signal.aborted) return
        setError(error instanceof Error ? error.message : 'Activity could not be refreshed')
      }
      timer = setTimeout(() => { void refresh() }, 1000)
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [api, executionId])
  const children = new Map<string | null, Observation['calls'][number][]>()
  for (const call of view?.calls ?? []) {
    const siblings = children.get(call.parentCallId) ?? []
    siblings.push(call); children.set(call.parentCallId, siblings)
  }
  const rows: {call: Observation['calls'][number]; depth: number}[] = []
  const stack = (children.get(null) ?? []).toReversed().map(call => ({call, depth: 0}))
  while (stack.length) {
    const row = stack.pop()!
    rows.push(row)
    for (const call of (children.get(row.call.id) ?? []).toReversed()) {
      stack.push({call, depth: row.depth + 1})
    }
  }
  const depthWidth = rows.reduce((width, row) => Math.max(width, row.depth * 4), 0)
  const outcome = view?.outcome
  const failed = outcome && outcome.status !== 'completed' && outcome.status !== 'cancelled'
  return <View style={{flex: 1, backgroundColor: color.surface}}>
    <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 12}}>
      <Text style={{color: color.ink, fontWeight: '600'}}>Activity</Text>
      <Button label="Close activity" icon="close" compact onPress={close} />
    </View>
    <ScrollView {...scroll} accessibilityLabel="Activity history" contentContainerStyle={{padding: 18, gap: 14}}>
      {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
      {outcome && <View style={{gap: 6}}>
        <Text style={{color: failed ? color.danger : color.muted, fontSize: 13}}>{outcome.status}</Text>
        {(failed || outcome.status === 'completed') && <Text selectable style={{color: color.secondary, fontSize: 12}}>{typeof outcome.content === 'string' ? outcome.content : JSON.stringify(outcome.content)}</Text>}
      </View>}
      {rows.map(({call, depth}) => {
        const usage = activityUsage(call, Date.now())
        return <View key={call.id} accessibilityLabel={`${call.name ?? 'Call'}: ${call.status}`}
        style={{flexDirection: 'row', gap: depthWidth ? 6 : 0}}>
        <View accessibilityLabel={`Nesting level ${depth}`} style={{width: depthWidth, flexDirection: 'row', gap: 3}}>
          {Array.from({length: depth}, (_, index) => <View key={index} style={{width: 1, backgroundColor: color.muted}} />)}
        </View>
        <View style={{flex: 1, gap: 4}}>
          <Text selectable style={{color: color.ink, fontSize: 13}}>{call.name ?? 'Call'}</Text>
          <Text style={{color: call.status === 'failed' || call.status === 'unknown' ? color.danger : color.muted, fontSize: 12}}>{call.status}</Text>
          {usage && <Text selectable style={{color: color.secondary, fontSize: 12, fontVariant: ['tabular-nums']}}>{usage.tokens}</Text>}
          {usage?.detail && <Text style={{color: color.muted, fontSize: 11}}>{usage.detail}</Text>}
          {!usage && call.status === 'running' && ['generate', 'classify'].includes(call.name ?? '')
            && <Text style={{color: color.muted, fontSize: 11}}>{activityWait(call, Date.now()) ?? 'Waiting for provider data…'}</Text>}
          {call.outcome && call.outcome.status !== 'completed' && call.outcome.status !== 'cancelled'
            && <Text selectable numberOfLines={8} style={{color: color.danger, fontSize: 12}}>{typeof call.outcome.content === 'string' ? call.outcome.content : JSON.stringify(call.outcome.content)}</Text>}
        </View>
      </View>})}
      {!rows.length && !outcome && <Text style={{color: color.muted}}>{executionId && !view ? 'Loading activity…' : 'No activity yet.'}</Text>}
    </ScrollView>
  </View>
}

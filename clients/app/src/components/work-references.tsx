import {useEffect, useRef, useState} from 'react'
import {ScrollView, Text, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {Api} from '../../../shared/api.ts'
import type {Snapshot} from '../client.ts'
import {ReferenceChip} from './reference-chip.tsx'
import {instanceStatus} from '../presentation.ts'
import {displayName} from './collection.tsx'
import {Button} from './button.tsx'
import {useTheme} from '../theme.tsx'

// Disposable projection of admitted call references. No parsing of model prose,
// result-shaped JSON, agent names or a second work registry in client storage.
export function WorkReferences({api, state, open}: {api: Api; state: Snapshot; open(id: string): void}) {
  const current = useRef(state); current.current = state
  const [ids, setIds] = useState<readonly string[]>([]), [error, setError] = useState('')
  const [depth, setDepth] = useState(16), [more, setMore] = useState(false)
  const {color} = useTheme()
  useEffect(() => {
    const controller = new AbortController(), history = new Map<string, {ids: string[]; previous?: string}>()
    let timer: ReturnType<typeof setTimeout> | undefined, revision: number | undefined
    const refresh = async () => {
      try {
        const observed = current.current, initial = observed.instances?.find(item => item.id === observed.instanceId)
        if (observed.executionId && (revision === undefined || revision !== initial?.revision)) {
          const collected = new Set<string>()
          let id: string | undefined = observed.executionId, count = 0
          while (id && count++ < depth) {
            let page = history.get(id)
            if (!page) {
              const calls = await api.calls(id, controller.signal, false)
              const status = await api.status(id, controller.signal)
              page = {ids: calls.calls.flatMap(call => call.instanceId ? [call.instanceId] : []),
                ...(status.previousExecutionId ? {previous: status.previousExecutionId} : {})}
              if (calls.outcome) history.set(id, page)
            }
            for (const related of page.ids) if (related !== observed.instanceId) collected.add(related)
            id = page.previous
          }
          if (controller.signal.aborted) return
          setIds([...collected]); setMore(!!id); revision = initial?.revision
        }
        setError('')
      } catch (error) {
        if (controller.signal.aborted) return
        setError(error instanceof Error ? error.message : 'Related work could not be observed')
      }
      if (!controller.signal.aborted) timer = setTimeout(() => {void refresh()}, 1000)
    }
    void refresh()
    return () => {controller.abort(); clearTimeout(timer)}
  }, [api, state.instanceId, state.executionId, depth])
  const items = ids.flatMap(id => state.instances?.find(item => item.id === id) ?? [])
  if (!items.length && !error && !more) return null
  return <View testID="related-work" style={{gap: 6, padding: 10, borderBottomWidth: 1, borderColor: color.border}}>
    <Text style={{color: color.secondary, fontSize: 12}}>Related work</Text>
    <ScrollView horizontal contentContainerStyle={{gap: 8}}>
      {items.map(item => <View key={item.id} style={{width: 280}}>
        <ReferenceChip title={displayName(item)} detail={[instanceStatus(item), item.preview].filter(Boolean).join(' · ')}
          icon={<Ionicons name="chatbubbles-outline" size={24} color={color.accent} />} busy={item.status === 'running'}
          onOpen={() => open(item.id)} hint="Open this agent's workspace in the side dock" testID="agent-reference" />
      </View>)}
    </ScrollView>
    {more && <Button label="Earlier related work" onPress={() => setDepth(value => value + 16)} />}
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger, fontSize: 12}}>{error}</Text>}
  </View>
}

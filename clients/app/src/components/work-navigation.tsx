import {useEffect, useRef, useState} from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {Api} from '../../../shared/api.ts'
import type {Conversation} from '../conversation.ts'
import {readNavigation, type Navigation} from '../../../../machine/ui/navigation.ts'
import {destination} from '../../../../machine/ports/destination.ts'
import {Button} from '../ui/button.tsx'
import {useStyle} from '../ui/style.tsx'
import type {OpenedReference} from '../ui-reference.ts'

export function WorkNavigation({api, conversation, messageId, navigation, onReference}: {api: Api; conversation: Conversation;
  messageId: string; navigation: Navigation; onReference?: ((reference: OpenedReference) => void) | undefined}) {
  const {color, scaled} = useStyle(), [valid, setValid] = useState(false), [error, setError] = useState('')
  const navigate = useRef(onReference)
  navigate.current = onReference
  useEffect(() => {
    const lifetime = new AbortController()
    void (async () => {
      const target = destination(navigation.destination), state = conversation.snapshot()
      if (target.machineId !== state.machineId || target.generation !== state.generation) throw new Error('This link belongs to an earlier machine generation.')
      const [caller, output, thread] = await Promise.all([api.inspect(navigation.execution, lifetime.signal), api.read(navigation.call, 0, lifetime.signal), api.thread(target.id, lifetime.signal)])
      const receipt = caller.calls.find(call => call.id === navigation.call)
      const original = output.records.find(record => record.direction === 'output' && record.id === navigation.call)
      if (receipt?.target?.id !== 'machine.session.present' || !receipt.dispatched || !original || !readNavigation(original.content)
        || JSON.stringify(original.content) !== JSON.stringify(navigation) || thread.id !== target.id) throw new Error('The original workspace publication is unavailable.')
      lifetime.signal.throwIfAborted(); setValid(true)
      if (navigate.current && await conversation.claimNavigation(messageId, navigation)) {lifetime.signal.throwIfAborted(); navigate.current?.({kind: 'thread', id: target.id})}
    })().catch(error => {if (!lifetime.signal.aborted) setError(error instanceof Error ? error.message : 'Work could not be opened')})
    return () => lifetime.abort()
  }, [api, conversation, messageId, navigation])
  return <View style={{gap: scaled(4)}}><Button label={'Open ' + navigation.title} disabled={!valid || !onReference} onPress={() => onReference?.({kind: 'thread', id: navigation.destination.id})} />
    {!!error && <Text style={{color: color.secondary, fontSize: scaled(12)}}>{error}</Text>}</View>
}

import {useEffect, useRef, useState} from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {Api} from '../../../shared/api.ts'
import type {Snapshot} from '../client.ts'
import type {Environment} from '../platform/contracts.ts'
import {readSchedules, type ScheduleView} from '../../../../server/observations.ts'
import type {ScheduleConfiguration} from '../../../../machine/schedules.ts'
import type {Json} from '../../../../machine/memory/json.ts'
import {Dialog} from '../platform/dialog.tsx'
import {Button} from '../ui/button.tsx'
import {TextField} from '../ui/text-field.tsx'
import {Notice} from '../ui/notice.tsx'
import {CollectionEmpty, Details, StatusLabel} from '../ui/collection.tsx'
import {useStyle} from '../ui/style.tsx'
import {Activity} from './activity.tsx'

export function Schedules({api, state, environment, items, connected}: {
  api: Api; state: Snapshot; environment: Environment; items: readonly ScheduleView[]; connected: boolean
}) {
  const {color, scaled, radius, font} = useStyle()
  const [editing, setEditing] = useState<ScheduleView | 'new'>(), [activity, setActivity] = useState<string>()
  const [busy, setBusy] = useState<string>(), [error, setError] = useState('')
  const lifetime = useRef(new AbortController())
  useEffect(() => {const controller = new AbortController(); lifetime.current = controller; return () => controller.abort()}, [])
  const command = async (item: ScheduleView, action: 'pause' | 'resume' | 'stop') => {
    if (busy || !connected) return
    setBusy(item.id); setError('')
    const signal = AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(30000)])
    try {
      if (action === 'stop') {
        // A run in its own session ends with that session; a run that continues
        // an existing session stops only its turn, and the session stays open.
        const {threadId} = await api.status(item.executionId!, signal)
        if (item.configuration.session) await api.interrupt(threadId, signal)
        else await api.close(threadId, signal)
      } else await api.resource('schedules', signal, {action, id: item.id})
    } catch (reason) {if (!lifetime.current.signal.aborted) setError(reason instanceof Error ? reason.message : 'Schedule change failed')}
    finally {if (!lifetime.current.signal.aborted) setBusy(undefined)}
  }
  const edit = async (item: ScheduleView) => {
    if (busy || !connected) return
    setBusy(item.id); setError('')
    try {
      // Start a draft from a fresh authoritative observation. The shared feed
      // may still be one poll behind a just-acknowledged Pause or Resume.
      const signal = AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(30000)])
      const current = readSchedules(await api.resource('schedules', signal)).items.find(value => value.id === item.id)
      if (!current) throw new Error('This schedule is no longer available')
      if (!lifetime.current.signal.aborted) setEditing(current)
    } catch (reason) {if (!lifetime.current.signal.aborted) setError(reason instanceof Error ? reason.message : 'Schedule could not be read')}
    finally {if (!lifetime.current.signal.aborted) setBusy(undefined)}
  }
  return <>
    <View style={{alignItems: 'flex-start'}}><Button label="Schedule an agent" icon="add" primary disabled={!connected} onPress={() => setEditing('new')} /></View>
    <Text style={{color: color.secondary}}>Background work runs while this machine is available. Closing a view does not pause it.</Text>
    {items.map(item => <View key={item.id} style={{padding: scaled(20), gap: scaled(12), borderRadius: radius(16), borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
      <Text style={{color: color.ink, fontWeight: font.weight.semibold}}>{item.configuration.name}</Text>
      <StatusLabel label={{active: 'Scheduled', paused: 'Paused', completed: 'No more runs planned', failed: 'Needs attention'}[item.status]} attention={!!item.reason} />
      {item.status === 'active' && <Text style={{color: color.secondary}}>Next: {new Date(item.next).toLocaleString()}</Text>}
      <Text style={{color: color.secondary}}>{item.runs} accepted · {item.skipped} skipped{item.configuration.maxRuns === undefined ? '' : ` · limit ${item.configuration.maxRuns}`}</Text>
      <Text style={{color: color.secondary, fontSize: scaled(12)}}>{item.configuration.session ? 'Continues the same session; busy turns are skipped.' : 'Each occurrence starts a new session.'} Accepted work may still be running or may have failed; open its activity to see the result.</Text>
      {!!item.reason && <Notice>{item.reason}</Notice>}
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(8)}}>
        <Button label={item.status === 'paused' ? 'Resume' : 'Pause'} accessibilityLabel={`${item.status === 'paused' ? 'Resume' : 'Pause'} ${item.configuration.name}`}
          icon={item.status === 'paused' ? 'play' : 'pause'} disabled={!connected || !!busy}
          onPress={() => {void command(item, item.status === 'paused' ? 'resume' : 'pause')}} />
        <Button label="Edit" accessibilityLabel={`Edit ${item.configuration.name}`} icon="edit" disabled={!connected || !!busy} onPress={() => {void edit(item)}} />
        {item.executionId && <Button label="Last execution" accessibilityLabel={`Activity for ${item.configuration.name}`} icon="activity" onPress={() => setActivity(item.executionId)} />}
      </View>
      {item.executionId && <Details label={`Execution controls for ${item.configuration.name}`}>
        <Text style={{color: color.secondary}}>{item.configuration.session
          ? 'Pause stops future admissions. Stop last run stops its turn in the session separately; external effects may already have happened.'
          : 'Pause stops future admissions. Stop last run closes its session separately; external effects may already have happened.'}</Text>
        <Button label="Stop last run" disabled={!connected || !!busy} icon="stop" onPress={() => {void command(item, 'stop')}} />
      </Details>}
    </View>)}
    {!items.length && <CollectionEmpty icon="schedule" title="Nothing scheduled" description="Choose an installed agent and when it should run." />}
    {!!error && <Notice>{error}</Notice>}
    {editing && <ScheduleEditor api={api} state={state} environment={environment} item={editing === 'new' ? undefined : editing} connected={connected} close={() => setEditing(undefined)} />}
    {activity && <Dialog title="Schedule activity" wide close={() => setActivity(undefined)}><View style={{height: scaled(440)}}><Activity api={api} executionId={activity} /></View></Dialog>}
  </>
}

function ScheduleEditor({api, state, environment, item, connected, close}: {
  api: Api; state: Snapshot; environment: Environment; item: ScheduleView | undefined; connected: boolean; close(): void
}) {
  const {color, scaled} = useStyle(), initial = item?.configuration
  const agents = (state.agents ?? []).filter(agent => agent.available && agent.selection?.preparation)
  const [agentId, setAgentId] = useState(initial?.agent ?? agents[0]?.id ?? '')
  const selected = agents.find(agent => agent.id === agentId)
  const [session, setSession] = useState(initial?.session ?? '')
  const sessions = (state.sessions ?? []).filter(value => value.agentId === agentId && value.acceptsInput)
  const [name, setName] = useState(initial?.name ?? '')
  const [input, setInput] = useState(initial?.input === undefined ? '' : typeof initial.input === 'string' ? initial.input : JSON.stringify(initial.input, null, 2))
  const [json, setJson] = useState(initial?.input !== undefined && typeof initial.input !== 'string')
  const [delay, setDelay] = useState('1'), [repeat, setRepeat] = useState(initial?.interval !== undefined)
  const [interval, setInterval] = useState(String((initial?.interval ?? 3600000) / 60000))
  const [maximum, setMaximum] = useState(initial?.maxRuns === undefined ? '' : String(initial.maxRuns))
  const [end, setEnd] = useState(initial?.until === undefined ? '' : new Date(initial.until).toISOString())
  const [missed, setMissed] = useState<'skip' | 'latest'>(initial?.missed ?? 'latest')
  const [calls, setCalls] = useState(String(initial?.limits.calls ?? 16)), [steps, setSteps] = useState(String(initial?.limits.steps ?? 64))
  const [concurrency, setConcurrency] = useState(String(initial?.limits.concurrency ?? 1)), [timeout, setTimeout] = useState(String((initial?.limits.timeout ?? 60000) / 1000))
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [attempt, setAttempt] = useState<Json>()
  const lifetime = useRef(new AbortController())
  useEffect(() => {const controller = new AbortController(); lifetime.current = controller; return () => controller.abort()}, [])
  const locked = busy || attempt !== undefined
  const number = (value: string, label: string, factor = 1) => {
    const parsed = Number(value) * factor
    if (!value.trim() || !Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`${label} must be a valid nonnegative number`)
    return parsed
  }
  const submit = async () => {
    if (busy || !connected) return
    setBusy(true); setError('')
    const signal = AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(30000)])
    try {
      let request = attempt
      if (!request) {
        let root = initial?.root.$ref, entry = initial?.entry
        if (!item) {
          if (!selected?.selection?.preparation) throw new Error('Choose an available installed agent')
          const preparation = (await api.preparations(signal)).find(value => value.root === selected.selection!.preparation)
          const declaration = preparation?.agents[selected.name]
          if (!preparation?.available || !declaration) throw new Error('The selected agent setup is unavailable; refresh the agent list')
          root = preparation.root; entry = declaration.entry
        }
        const wait = number(delay, 'Start delay', 60000)
        if (wait < 1000) throw new Error('Choose a start delay of at least one second')
        const payload: Json | undefined = json ? JSON.parse(input) as Json : input || session ? input : undefined
        const until = end.trim() ? Date.parse(end) : undefined
        if (until !== undefined && (!Number.isSafeInteger(until) || !/(Z|[+-]\d{2}:\d{2})$/i.test(end.trim()))) throw new Error('End time must include a date, time and timezone, such as 2026-10-14T09:00:00Z')
        const configuration: ScheduleConfiguration = {name: name.trim() || selected?.title || 'Background work', root: root!, entry: entry!,
          ...(agentId ? {agent: agentId} : {}), ...(session ? {session} : {}), ...(payload === undefined ? {} : {input: payload}),
          start: Date.now() + wait, ...(repeat ? {interval: number(interval, 'Interval', 60000)} : {}),
          ...(maximum.trim() ? {maxRuns: number(maximum, 'Total run limit')} : {}), ...(until === undefined ? {} : {until}), missed,
          limits: {calls: number(calls, 'Calls'), steps: number(steps, 'Steps'), concurrency: number(concurrency, 'Concurrency'), timeout: number(timeout, 'Timeout', 1000)}}
        request = {action: item ? 'update' : 'create', requestId: environment.identity(), configuration,
          ...(item ? {id: item.id, version: item.version} : {})}
        setAttempt(request)
      }
      await api.resource('schedules', signal, request)
      if (!lifetime.current.signal.aborted) close()
    } catch (reason) {if (!lifetime.current.signal.aborted) setError(reason instanceof Error ? reason.message : 'Schedule change failed')}
    finally {if (!lifetime.current.signal.aborted) setBusy(false)}
  }
  const field = (label: string, value: string, change: (value: string) => void, description?: string) =>
    <TextField label={label} accessibilityLabel={label} value={value} onChangeText={change} editable={!locked} description={description} />
  return <Dialog title={item ? 'Edit schedule' : 'Schedule an agent'} wide close={close}>
    {!item && <><Text style={{color: color.secondary}}>Agent</Text><View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(6)}}>
      {agents.map(agent => <Button key={agent.id} label={agent.title ?? agent.name} selected={agent.id === agentId} disabled={locked}
        onPress={() => {setAgentId(agent.id); setSession('')}} />)}</View>
      {!agents.length && <Notice>No installed agent is ready. Configure an agent before scheduling it.</Notice>}
      <Text style={{color: color.secondary}}>Context</Text><View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(6)}}>
        <Button label="Fresh run" selected={!session} disabled={locked} onPress={() => setSession('')} />
        {sessions.map(value => <Button key={value.id} label={`Continue: ${value.preview || value.title || value.name}`} selected={session === value.id} disabled={locked} onPress={() => setSession(value.id)} />)}
      </View></>}
    {session && <Text style={{color: color.secondary}}>This shares an existing session. Busy turns are skipped. A live execution keeps its accepted limits; the limits below apply when continuing after it ends.</Text>}
    {field('Schedule name', name, setName)}
    <View style={{flexDirection: 'row', gap: scaled(6)}}><Button label="Text input" selected={!json} disabled={locked} onPress={() => setJson(false)} />
      <Button label="JSON input" selected={json} disabled={locked} onPress={() => setJson(true)} /></View>
    <TextField label="Input for each run" accessibilityLabel="Input for each run" value={input} onChangeText={setInput} editable={!locked} multiline description="Use the input this agent expects. Fresh runs may accept no input; an existing session receives a message." />
    {field('Start in minutes', delay, setDelay, 'Measured from saving this change. Existing work keeps its original deadline.')}
    <View style={{flexDirection: 'row', gap: scaled(6)}}><Button label="Once" selected={!repeat} disabled={locked} onPress={() => setRepeat(false)} />
      <Button label="Repeat" selected={repeat} disabled={locked} onPress={() => setRepeat(true)} /></View>
    {repeat && field('Repeat every minutes', interval, setInterval, 'A fixed interval, not a local calendar rule. Overlapping work is skipped.')}
    {field('Total run limit', maximum, setMaximum, `Optional. Counts include previously accepted work${item ? ` (${item.runs} so far)` : ''}; editing never resets them.`)}
    {field('End time', end, setEnd, 'Optional ISO time with timezone. Leave empty to keep recurring intent enabled until paused.')}
    <Text style={{color: color.secondary}}>When the machine misses several times</Text>
    <View style={{flexDirection: 'row', gap: scaled(6)}}><Button label="Run latest" selected={missed === 'latest'} disabled={locked} onPress={() => setMissed('latest')} />
      <Button label="Skip missed" selected={missed === 'skip'} disabled={locked} onPress={() => setMissed('skip')} /></View>
    <Details label="Execution limits">
      {field('Calls per execution', calls, setCalls)}{field('Steps per execution', steps, setSteps)}
      {field('Tasks at once', concurrency, setConcurrency)}{field('Timeout in seconds', timeout, setTimeout)}
    </Details>
    <Text style={{color: color.secondary}}>Waiting uses no model. The agent decides what work to do with its granted tools; model and provider work may incur charges. Notifications require an explicit action by the agent.</Text>
    {item?.status === 'paused' && <Text style={{color: color.secondary}}>This schedule will remain paused after saving.</Text>}
    {!!error && <Notice>{error}</Notice>}
    {attempt !== undefined && !!error && <Text style={{color: color.secondary}}>Retry sends the same change with the same request identity. Close this draft and inspect the schedule before making a different change.</Text>}
    <View style={{alignItems: 'flex-start'}}><Button label={busy ? 'Saving…' : attempt ? 'Retry same change' : item ? 'Save schedule' : 'Create schedule'} primary disabled={busy || !connected || !item && !selected} onPress={() => {void submit()}} /></View>
  </Dialog>
}

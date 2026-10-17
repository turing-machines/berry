import {Notice} from '../ui/notice.tsx'
import {PanelHeader} from '../ui/panel-header.tsx'
import { useEffect, useState } from 'react'
import {ScrollView, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type { Api, Observation, Page } from '../../../shared/api.ts'
import { useStyle } from '../ui/style.tsx'
import {ActivityReports, activityRows, activityUsage, activityWait} from '../activity.ts'
import {ActivityMessage} from './activity-message.tsx'
import { useAutoScroll } from '../scroll.ts'
import type {Environment} from '../platform/contracts.ts'
import type {MediaPart} from './attachments.tsx'
import {Message} from './message.tsx'
import {Surface} from './surface.tsx'
import {audioInvitation} from '../../../shared/audio.ts'
import {AudioPanel, AudioInvitation, useAudioConnection} from './audio-panel.tsx'
import {Disclosure} from '../ui/disclosure.tsx'
import {Value} from './value.tsx'

// The journal owns call identities and parentage. This view only observes;
// closing or switching it aborts reads without cancelling execution. A thread's
// activity spans its continuations; without one, it is the execution's own.
export function Activity({api, executionId, threadId, output, close}: {api: Api; executionId: string | undefined; threadId?: string | undefined;
  output?: {cursor: number; environment: Environment; onOpen(parts: readonly MediaPart[], index: number): void} | undefined; close?(): void}) {
  const {color, scaled} = useStyle()
  const activityId = threadId ?? executionId, scope = threadId ? 'threads' : 'executions'
  const {scroll} = useAutoScroll(activityId)
  const [view, setView] = useState<Observation>()
  const [error, setError] = useState('')
  const [records, setRecords] = useState<Page['records']>([])
  const [outputError, setOutputError] = useState('')
  const [reports, setReports] = useState<ActivityReports['items']>([])
  const [reportError, setReportError] = useState('')
  const observeOutput = output !== undefined
  const audio = useAudioConnection(api, executionId)
  useEffect(() => {
    setReports([]); setReportError('')
    if (!activityId) return
    const controller = new AbortController(), reports = new ActivityReports()
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      try {
        for await (const items of reports.refresh(api, activityId, scope, controller.signal)) {
          if (controller.signal.aborted) return
          setReports(items); setReportError('')
        }
      } catch (error) {
        if (controller.signal.aborted) return
        setReportError(error instanceof Error ? error.message : 'Reported activity could not be refreshed')
      }
      timer = setTimeout(() => {void refresh()}, 1000)
    }
    void refresh()
    return () => {controller.abort(); clearTimeout(timer)}
  }, [api, activityId, scope])
  useEffect(() => {
    setRecords([]); setOutputError('')
    if (!executionId || !output) return
    const controller = new AbortController()
    let cursor = Math.max(0, output.cursor - 64), timer: ReturnType<typeof setTimeout> | undefined
    const observe = async () => {
      try {
        for await (const page of api.subscribe(executionId, cursor, controller.signal)) {
          if (controller.signal.aborted) return
          cursor = page.cursor
          setOutputError('')
          setRecords(previous => [...previous, ...page.records.filter(record => record.direction === 'output')].slice(-128))
          if (page.outcome && !page.more) return
        }
      } catch (error) {
        if (!controller.signal.aborted) setOutputError(error instanceof Error ? error.message : 'Output could not be observed')
      }
      if (!controller.signal.aborted) timer = setTimeout(() => {void observe()}, 1000)
    }
    void observe()
    return () => {controller.abort(); clearTimeout(timer)}
  }, [api, executionId, observeOutput])
  useEffect(() => {
    setView(undefined); setError('')
    if (!activityId) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      try {
        const next = await api.calls(activityId, controller.signal, scope)
        if (controller.signal.aborted) return
        setView(next); setError('')
        if (next.outcome && !threadId) return
      } catch (error) {
        if (controller.signal.aborted) return
        setError(error instanceof Error ? error.message : 'Activity could not be refreshed')
      }
      timer = setTimeout(() => { void refresh() }, 1000)
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [api, activityId, scope])
  const rows = activityRows(view?.calls ?? [])
  const depthWidth = rows.reduce((width, row) => Math.max(width, row.depth * 4), 0)
  const outcome = view?.outcome
  const failed = outcome && outcome.status !== 'completed' && outcome.status !== 'cancelled'
  return <View style={{flex: 1, backgroundColor: color.surface}}>
    <PanelHeader title="Activity" close={close} closeLabel="Close activity" />
    <ScrollView {...scroll} accessibilityLabel="Activity history" contentContainerStyle={{padding: scaled(18), gap: scaled(14)}}>
      {!!error && <Notice>{error}</Notice>}
      {!!outputError && <Notice>{outputError}</Notice>}
      {!!reportError && <Notice>{reportError}</Notice>}
      {view?.input!==undefined && <View style={{gap:scaled(6)}}><Text style={{color:color.muted}}>Original request</Text>
        <Value value={view.input} /></View>}
      {!!records.length && <View testID="execution-output" style={{gap: scaled(8)}}>
        <Text style={{color: color.muted}}>Recent output</Text>
        {records.map(record => audioInvitation(record.content) && executionId
          ? <AudioInvitation key={record.sequence} audio={audio} source={{executionId, recordId: record.id}} />
          : output && <Message key={record.sequence} value={record.content} mine={false} api={api}
            source={executionId ? {executionId, recordId: record.id} : undefined} onOpen={output.onOpen}
            renderSurface={source => <Surface key={`${source.surface}/${source.revision}`} api={api} source={source} identity={output.environment.identity} />} />)}
      </View>}
      {outcome && <View style={{gap: scaled(6)}}>
        <Text style={{color: failed ? color.danger : color.muted, fontSize: scaled(13)}}>{outcome.status}</Text>
        {(failed || outcome.status === 'completed') && <Value value={outcome.content} />}
      </View>}
      {!!reports.length && <ActivityMessage entries={reports.map(({id, report}) => ({id, report}))} state="history" />}
      {rows.map(({call, depth}, index) => {
        const usage = activityUsage(call, Date.now()), wait = activityWait(call, Date.now())
        return <View key={call.id} accessibilityLabel={`${call.title ?? call.name ?? 'Call'}: ${call.status}`}
        style={{flexDirection: 'row', gap: scaled(depthWidth ? 6 : 0)}}>
        <View accessibilityLabel={`Nesting level ${depth}`} style={{width: depthWidth, flexDirection: 'row', gap: scaled(3)}}>
          {Array.from({length: depth}, (_, index) => <View key={index} style={{width: scaled(1), backgroundColor: color.muted}} />)}
        </View>
        <View style={{flex: 1, gap: scaled(4)}}>
          <Text selectable style={{color: color.ink, fontSize: scaled(13)}}>{call.title ?? call.name ?? 'Call'}</Text>
          <Text style={{color: call.status === 'failed' || call.status === 'unknown' ? color.danger : color.muted, fontSize: scaled(12)}}>{call.status}</Text>
          {usage && <Text selectable style={{color: color.secondary, fontSize: scaled(12), fontVariant: ['tabular-nums']}}>{usage.tokens}</Text>}
          {usage?.detail && <Text style={{color: color.muted, fontSize: scaled(11)}}>{usage.detail}</Text>}
          {wait ? <Text style={{color: color.muted, fontSize: scaled(11)}}>{wait}</Text>
            : !usage && call.status === 'running' && ['generate', 'classify'].includes(call.name ?? '')
              && <Text style={{color: color.muted, fontSize: scaled(11)}}>Waiting for provider data…</Text>}
          {call.outcome && call.outcome.status !== 'completed' && call.outcome.status !== 'cancelled'
            && <Value value={call.outcome.content} />}
          {!['generate', 'classify'].includes(call.name ?? '') && activityId && <Disclosure label="Call details">
            <CallDetails api={api} id={activityId} offset={index} call={call} scope={scope} />
          </Disclosure>}
        </View>
      </View>})}
      {!rows.length && !reports.length && !outcome && <Text style={{color: color.muted}}>{executionId && !view ? 'Loading activity…' : 'No activity yet.'}</Text>}
    </ScrollView>
    {audio.state && <AudioPanel state={audio.state} mute={audio.mute} close={audio.close} />}
  </View>
}

function CallDetails({api, id, offset, call, scope}: {api: Api; id: string; offset: number; call: Observation['calls'][number]; scope: 'threads' | 'executions'}) {
  const {color, scaled} = useStyle(), [detail, setDetail] = useState<Observation['calls'][number]>(), [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void api.callDetails(id, offset, call.id, controller.signal, scope).then(value => {
      if (!controller.signal.aborted) {setDetail(value); setError('')}
    }).catch(error => {if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Call details are unavailable')})
    return () => controller.abort()
  }, [api, id, offset, call.id, call.status, scope])
  return <View style={{gap: scaled(8), minWidth: 0}}>
    {!!error && <Notice>{error}</Notice>}
    {!detail && !error && <Text style={{color: color.muted, fontSize: scaled(12)}}>Loading call details…</Text>}
    {detail?.args !== undefined && <><Text style={{color: color.muted, fontSize: scaled(11)}}>Input</Text><Value value={detail.args} /></>}
    {detail?.progress && <><Text style={{color: color.muted, fontSize: scaled(11)}}>Progress</Text><Value value={detail.progress.content} /></>}
    {detail?.outcome && <><Text style={{color: color.muted, fontSize: scaled(11)}}>Result · {detail.outcome.status}</Text><Value value={detail.outcome.content} /></>}
  </View>
}

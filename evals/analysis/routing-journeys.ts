import {join} from 'node:path'
import {EvidenceReader} from '../evidence.ts'
import {importBundle} from '../../machine/memory/bundle.ts'
import {assertRoutingOwnership} from '../fixtures/semantic-delivery.ts'
import type {Call} from '../../machine/control/call.ts'

// Retained History only. No Machine, dispatch, model request or rewritten grade.
export async function analyseRoutingJourney(trial: string) {
  const evidence = await EvidenceReader.open(join(trial, 'evidence'))
  const {memory, root} = importBundle(await evidence.bytes('history.bundle'))
  const commits: any[] = []; let ref: string | null = root
  while (ref) {const commit = memory.get(ref) as any; commits.push(commit); ref = commit.previous?.$ref ?? null}
  const events: any[] = commits.reverse().flatMap(commit => commit.events)
  const results = await evidence.json<any>('results')
  const calls = new Map<string, Call>(), owners = new Map<string, string>()
  for (const event of events) {
    if (event.type === 'execution.stepped') for (const call of event.calls) {calls.set(call.id, call); owners.set(call.id, event.executionId)}
    if (event.type === 'call.completed' && calls.has(event.callId)) calls.set(event.callId, {...calls.get(event.callId)!, outcome: memory.get(event.outcome) as any})
  }
  const executions = [...new Set(owners.values())].map(id => ({id, calls: [...calls.values()].filter(call => owners.get(call.id) === id)}))
  const read = (ref: string | null) => ref ? memory.get(ref) as any : null
  return {evidence: evidence.hash, cases: await Promise.all(results.results.map(async (result: any) => {
    const admission = await evidence.json<any>('admissions/' + result.id)
    const begin = events.findIndex(event => event.type === 'port.message' && event.portId === admission.assistant && event.message.id === result.id)
    if (begin < 0) throw Error('Missing original input: ' + result.id)
    let end = events.findIndex((event, index) => index > begin && event.type === 'port.message' && event.portId === admission.assistant
      && event.message.direction === 'input' && !event.message.source)
    if (end < 0) end = events.length
    const selectedEvents = events.slice(begin, end)
    const ids = new Set(selectedEvents.filter(event => event.type === 'execution.stepped').flatMap(event => event.calls.map((call: Call) => call.id)))
    const selected = [...calls.values()].filter(call => ids.has(call.id))
    let ownership: string
    try {assertRoutingOwnership(executions, selected); ownership = 'passed'}
    catch (error) {ownership = error instanceof Error ? error.message : String(error)}
    const messages = selectedEvents.filter(event => event.type === 'port.message' && event.portId === admission.assistant)
      .map(event => ({...event.message, at: event.at, content: read(event.message.content)}))
    const firstText = messages.find(message => message.direction === 'output' && message.kind === 'message'
      && (typeof message.content === 'string' && message.content.trim() || message.content?.type === 'response.completed'))
    const firstChip = messages.find(message => message.content?.type === 'ui.presentation')
    const modelTimes = selected.filter(call => ['generate', 'classify'].includes(call.target?.definition.name ?? '')).map(call => {
      const accepted = selectedEvents.find(event => event.type === 'execution.stepped' && event.calls.some((item: Call) => item.id === call.id))?.at
      const dispatched = selectedEvents.find(event => event.type === 'call.dispatched' && event.callId === call.id)?.at
      const completed = selectedEvents.find(event => event.type === 'call.completed' && event.callId === call.id)?.at
      return {id: call.id, name: call.target!.definition.name, owner: owners.get(call.id), status: call.outcome?.status,
        queueMs: dispatched === undefined ? null : dispatched - accepted,
        runMs: completed === undefined || dispatched === undefined ? null : completed - dispatched}
    })
    return {id: result.id, originalStatus: result.status, originalReason: result.reason, ownership,
      timing: {totalMs: result.elapsedMs, firstTextMs: firstText ? firstText.at - admission.started : null,
        chipMs: firstChip ? firstChip.at - admission.started : null, models: modelTimes},
      routes: selected.filter(call => call.target?.definition.name === 'route_request').map(call => ({id: call.id, input: read(call.args), outcome: call.outcome})),
      choices: selected.filter(call => call.target?.definition.name === 'route_choice').map(call => ({id: call.id, input: read(call.args), outcome: call.outcome})),
      deliveries: selected.filter(call => ["machine.execution.start", "machine.execution.send"].includes(call.target?.definition.name ?? '')).map(call => ({id: call.id, name: call.target!.definition.name, outcome: call.outcome})),
      chips: messages.filter(message => message.content?.type === 'ui.presentation').map(message => ({id: message.id, sequence: message.sequence, content: message.content})),
      presentations: selected.filter(call => call.target?.definition.name === "machine.ui.publish").map(call => ({id: call.id, outcome: call.outcome})),
      answers: messages.filter(message => message.content?.type === 'response.completed').map(message => message.content.response.content)}
  }))}
}

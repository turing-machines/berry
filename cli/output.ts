import {isObject} from '../utils/object.ts'
import {presentProblem, problemOf, problemText, type Problem} from '../adapters/http/problem.ts'
import {InvalidCallInput} from '../runtime/linking/invalid-call-input.ts'
import {clearLine, cursorTo} from 'node:readline'
import {stripVTControlCharacters} from 'node:util'
import {terminalLine} from './terminal-rows.ts'
import {TerminalTable} from './terminal-table.ts'
import {UsageError} from './arguments.ts'
import {displaySessionId, SessionSelectionError} from '../sdk/client/session-control.ts'
import {outcomeMessage} from '../adapters/content/session-result.ts'

export function printLocalRuntime(url: string, entries: Readonly<Record<string, string>>, json: boolean, foreground = false, print = console.log) {
  if (json) print(JSON.stringify({url, entries, storage: 'sqlite'}))
  else {
    print('Local runtime running at ' + url)
    if (foreground) print('Press Ctrl+C to stop.')
    for (const [name, binding] of Object.entries(entries)) print(name + '  berry run ' + binding)
  }
}

export class Progress {
  readonly #enabled: boolean
  #timer: ReturnType<typeof setInterval> | undefined
  #label = ''
  constructor(options: ReadonlyMap<string, string>) {
    this.#enabled = !options.has('--json')
  }
  start(label: string, fraction?: number): void {
    if (!this.#enabled || !process.stderr.isTTY || process.env.TERM === 'dumb') return
    if (fraction !== undefined) {
      const percent = Math.floor(100 * fraction)
      const columns = process.stderr.columns || 80
      const width = Math.max(0, Math.min(20, Math.floor(columns / 3), columns - 8))
      const filled = Math.floor(width * percent / 100)
      const bar = width ? '[' + '#'.repeat(filled) + '-'.repeat(width - filled) + '] ' : ''
      const meter = bar + percent + '%'
      label = (label.slice(0, Math.max(0, columns - meter.length - 2)) + ' ' + meter).trimStart()
    }
    if (label === this.#label) return
    this.#label = label
    if (fraction !== undefined) {
      clearInterval(this.#timer)
      this.#timer = undefined
      this.#render('')
      // Commit the last frame before the next phase redraws the line. ConPTY
      // can coalesce successive in-place writes into a single screen update.
      if (fraction === 1) process.stderr.write('\n')
      return
    }
    if (this.#timer) return
    const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
    let frame = 0
    const render = () => this.#render(frames[frame++ % frames.length] + ' ')
    render()
    this.#timer = setInterval(render, 80)
    this.#timer.unref()
  }
  #render(prefix: string): void {
    clearLine(process.stderr, 0); cursorTo(process.stderr, 0)
    process.stderr.write(prefix + this.#label)
  }
  stop(): void {
    clearInterval(this.#timer); this.#timer = undefined
    if (this.#label) {clearLine(process.stderr, 0); cursorTo(process.stderr, 0)}
    this.#label = ''
  }
}

function interrupted(error: unknown) {return error instanceof DOMException && error.name === 'AbortError'}

export function cliNotice(error: unknown): string {
  if (interrupted(error)) return 'Command interrupted.'
  const problem = problemOf(error)
  return ['trace', 'debug'].includes(process.env.BERRY_LOG ?? '') ? problemText(problem) : presentProblem(problem).text
}

// A connection refusal happens before dispatch. A lost response can follow a
// committed mutation, so only the latter needs the original replay identity.
function uncertain(problem: Problem): boolean {
  return problem.domain === 'transport' && ['NETWORK', 'TIMEOUT', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE',
    'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(problem.reason)
    || (problem.status ?? 0) >= 500 || problem.reason === 'INVALID_RESPONSE'
}

export function reportFailure(error: unknown, retry?: string, resume?: string): void {
  const problem = problemOf(error)
  const invalidInput = error instanceof InvalidCallInput || problem.domain === 'runtime' && problem.reason === InvalidCallInput.reason
  process.exitCode = invalidInput || error instanceof UsageError || error instanceof SessionSelectionError ? 2 : process.exitCode || (interrupted(error) ? 130 : 1)
  console.error(cliNotice(error))
  if (invalidInput) console.error("Pass matching JSON with --input '<json>' or read it from a file with --input @file.json.")
  else if (problem.domain === 'runtime' && (problem.reason === 'SESSION_FINISHED' || problem.reason === 'INPUT_CLOSED'))
    console.error('Start a new session with berry run <project> --input "your message", or find one with berry session list --status waiting-for-input.')
  else if (problem.domain === 'runtime' && problem.reason === 'SESSION_NOT_FOUND')
    console.error('List available sessions with berry session list.')
  else if (resume) console.error('Inspect the accepted session with ' + resume + '.')
  else if (retry && uncertain(problem))
    console.error('If you repeat this command, reuse ' + retry + ' to avoid a duplicate request.')
}

function elapsed(value: unknown, now: number) {
  if (typeof value !== 'number') return '—'
  const seconds = Math.max(0, Math.floor((now - value) / 1000))
  if (seconds < 60) return 'just now'
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago'
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago'
  return Math.floor(seconds / 86400) + 'd ago'
}

export function label(value: unknown): string {
  if (value === 'waiting-for-input') return 'WFI'
  const text = String(value).replaceAll('-', ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function messageLine(role: 'user' | 'assistant', text: string): string {
  return (role === 'user' ? 'You: ' : 'Assistant: ') + stripVTControlCharacters(text)
}

const shellArgument = (value: string) => /^[\w./:@+-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'"

export function sessionCommand(command: string, session?: string): string {
  const args = command.startsWith('history ') ? ['berry', command] : ['berry session', command]
  if (session) args.push(shellArgument(displaySessionId(session)))
  return args.join(' ')
}

function diagnosticLines(record: Record<string, unknown>, detail?: string): string[] {
  const lines = []
  if (detail) lines.push('Reason   ' + stripVTControlCharacters(detail))
  if (typeof record.error === 'string' && record.error && record.error !== detail)
    lines.push('Reason   ' + stripVTControlCharacters(record.error))
  if (typeof record.cleanup === 'string' && record.cleanup) lines.push('Cleanup  ' + stripVTControlCharacters(record.cleanup))
  return lines
}

export function sessionDetails(item: Record<string, unknown>): string {
  const call = item.call
  if (!isObject(call)) throw new Error('Missing session call')
  const outcome = isObject(call.outcome) ? call.outcome : undefined
  let text = ['Session ' + displaySessionId(String(item.id)),
    ...(typeof item.title === 'string' ? ['Title    ' + terminalLine(item.title)] : []),
    ...(typeof item.agent === 'string' ? ['Agent    ' + item.agent] : []),
    ...(isObject(item.origin) ? ['Fork of  ' + displaySessionId(String(item.origin.session)) + '  revision ' + item.origin.revision + '  ' + item.origin.mode] : []),
    'Status   ' + label(item.status), 'Created  ' + new Date(Number(item.createdAt)).toISOString(),
    'Updated  ' + (typeof item.updatedAt === 'number' ? new Date(item.updatedAt).toISOString() : '—'),
    'Binding  ' + call.binding, 'History  ' + (item.persist ? 'Saved' : 'Memory only')].join('\n')
  const detail = outcome && outcome.status !== 'completed' ? outcomeMessage(outcome.value) : undefined
  text = [text, ...diagnosticLines(call, detail)].join('\n')
  if (item.persist && outcome && (outcome.status === 'failed' || outcome.status === 'unknown' || outcome.status === 'deadline'))
    text += '\nInspect  ' + sessionCommand('history entries', String(item.id))
  if (!detail && outcome?.value !== null && outcome?.value !== undefined) text += '\n' + (typeof outcome.value === 'string' ? outcome.value : JSON.stringify(outcome.value))
  return text
}

export function sessionTable(items: readonly Record<string, unknown>[], columns?: number) {
  const now = Date.now(), year = new Date(now).getUTCFullYear()
  const rows = items.map(row => {
    const created = new Date(Number(row.createdAt))
    return [displaySessionId(String(row.id)), elapsed(row.updatedAt, now), String(row.title || '—'),
      String(row.agent ?? row.binding ?? '—'), label(row.status), row.persist ? 'Yes' : 'No',
      created.toISOString().slice(created.getUTCFullYear() === year ? 5 : 0, 16).replace('T', ' ')]
  })
  return TerminalTable.format(['Session ID', 'Active', 'Title', 'Agent', 'Status', 'Persist', 'Created (UTC)'], rows,
    {flex: 2, optional: columns === undefined ? [6, 5, 3, 4] : [6, 5, 1, 3, 4], fill: columns !== undefined}, columns)
}

export function printResult(command: string, value: unknown, options: ReadonlyMap<string, string>, session?: string): void {
  if (value === undefined) return
  if (options.has('--json')) {console.log(JSON.stringify(value)); return}
  const item = isObject(value) ? value : {}
  let text: string
  if (command === 'eval' && Array.isArray(value)) text = value.join('\n')
  else if (command === 'eval compare' && Array.isArray(item.cases)) {
    const rows = item.cases.map(pair => {
      const sample = pair.candidate ?? pair.baseline
      return [sample.scenario, sample.inputHash.slice(0, 12), pair.baseline ? pair.baseline.passed + '/' + pair.baseline.requested : '—',
        pair.candidate ? pair.candidate.passed + '/' + pair.candidate.requested : '—', pair.change]
    })
    text = TerminalTable.format(['Scenario', 'Input', 'Baseline', 'Candidate', 'Observed Change'], rows)
  }
  else if (command === 'runtime list' && Array.isArray(value)) {
    const rows = value.filter(isObject)
    const items = rows.map(row => [
      (typeof row.id === 'string' ? row.id.split('-', 1)[0] : '—') + (row.current ? ' *' : ''),
      String(row.name), row.status ? label(row.status) : '—',
    ])
    text = items.length ? TerminalTable.format(['Runtime', 'Name', 'Status'], items, {flex: 1, optional: []}) : 'No runtimes.'
  } else if (command === 'session list' && Array.isArray(item.items)) {
    const rows = item.items.filter(isObject)
    text = rows.length ? sessionTable(rows)
      : 'No matching sessions. To keep a completed run, start it with --persist.'
  } else if (command === 'session read') text = sessionDetails(item)
  else if (command === 'history entries' && Array.isArray(item.entries)) {
    const rows = item.entries.filter(isObject).map(row => {
      const {position, type, thread, call, ...content} = row
      const outcome = isObject(row.outcome) ? row.outcome : undefined
      const diagnostics = diagnosticLines(row, outcome && outcome.status !== 'completed' ? outcomeMessage(outcome.value) : undefined)
      return [String(position), String(type), String(call ?? ''), String(thread ?? ''), diagnostics.length ? diagnostics.join('  ') : JSON.stringify(content)]
    })
    text = rows.length ? TerminalTable.format(['Position', 'Type', 'Call', 'Thread', 'Details'], rows) : 'No exchanges on this history page.'
    if (item.next) {
      const flags = ['--ancestors', '--published'].filter(flag => options.has(flag))
      text += '\nNext page: ' + [sessionCommand('history entries', String(item.session)), ...flags, '--after', shellArgument(String(item.next))].join(' ')
    }
  } else if (command === 'session messages' && Array.isArray(value)) {
    text = value.map(message => messageLine(message.role, message.text)).join('\n\n') || 'No recorded messages.'
  } else if (command === 'history search' && Array.isArray(item.matches) && Array.isArray(item.coverage)) {
    const rows = item.matches.filter(isObject).map(hit => [String(hit.position), JSON.stringify(hit.excerpt)])
    text = rows.length ? TerminalTable.format(['Position', 'Excerpt'], rows) : 'No matches.'
    for (const source of item.coverage.filter(isObject))
      text += '\nSearched through revision ' + (source.indexedThrough ?? 'none') + ' of ' + source.revision + '.'
  } else if (command === 'session export') {
    text = 'Saved history to ' + item.file
  } else if (command === 'history file') {
    text = 'Saved file to ' + item.file
  } else if (command === 'deploy') {
    text = 'Deployed ' + item.name + ' to ' + item.destination + '.'
    const entries = Object.keys(isObject(item.entries) ? item.entries : {})
    for (const entry of entries) {
      const args = ['berry run', shellArgument(String(item.name)), '--export', shellArgument(entry)]
      text += '\n' + args.join(' ')
    }
  } else if (command === 'runtime models' && Array.isArray(item.models)) {
    const rows = item.models.map(row => [row.kind, row.provider, row.model, row.unavailable ? 'unavailable' : row.selected ? 'default' : ''])
    const kind = typeof item.kind === 'string' ? item.kind : 'generation'
    text = rows.length ? TerminalTable.format(['Operation', 'Provider', 'Model', 'Status'], rows) : item.kind ? 'No available models for ' + kind + '.' : 'No default models selected.'
    if (!item.kind) text += '\nList generation models: berry runtime models generation'
    else {
      const example = item.models.find(row => !row.selected && !row.unavailable) ?? item.models.find(row => !row.unavailable)
      if (example) text += '\nSet the ' + kind + ' default: ' + ['berry runtime models', kind, shellArgument(example.model),
        '--provider', shellArgument(example.provider)].join(' ')
    }
  }
  else if (command === 'runtime secret set') text = 'Saved ' + item.name + '.'
  else if (command === 'runtime secret remove') text = 'Removed ' + item.name + '.'
  else if (command === 'run' || command === 'session start' || command === 'session fork') text =
    (options.has('--background') ? '' : 'Started session ') + displaySessionId(String(item.sessionId))
  else if (command === 'session rename') text = 'Renamed session ' + displaySessionId(String(item.id))
  else if (command === 'session delete') text = 'Deleted saved session ' + displaySessionId(String(item.id))
  else if (command === 'session stop' && options.has('--all'))
    text = 'Stop requested for ' + item.requested + (item.requested === 1 ? ' session.' : ' sessions.')
      + (item.failed ? ' Failed: ' + item.failed + '.' : '')
  else if (command === 'session stop') text = 'Stop requested for ' + displaySessionId(String(item.id))
  else if (command === 'session input close') text = 'Closed input for ' + displaySessionId(String(item.sessionId))
  else if (command === 'session child stop') text = 'Stop requested for call ' + item.callId
  else if (command === 'session input write') text = 'Input accepted. Open the session with:\n' + sessionCommand('open', session)
  else if (command === 'runtime config') text = JSON.stringify(value, null, 2)
  else throw new Error('Unknown CLI result: ' + command)
  if (command === 'run' && !options.has('--background')) console.error(text)
  else console.log(text)
}

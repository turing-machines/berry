import type {SessionUpdate} from '@agentclientprotocol/sdk'
import type {ActivityReport, ReportStatus} from '../../machine/ports/report.ts'
import {address} from '../../machine/memory/value.ts'
import {readContent, type Content} from '../../machine/ports/content.ts'
import {MediaType} from '../../utils/media-type.ts'
import {isObject} from '../../utils/object.ts'

// Both live output and replay use the ordinary Content vocabulary. Native
// resource links stay observations; this conversion never obtains remote bytes.
export function acpMessageContent(update: SessionUpdate): string | Content | undefined {
  if (update.sessionUpdate !== 'agent_message_chunk' && update.sessionUpdate !== 'user_message_chunk') return
  const content = update.content
  if (content.type === 'text') return content.text
  if (content.type === 'resource_link') return `[Native resource: ${content.name}]`
  if (content.type === 'resource') {
    const resource = content.resource
    if ('text' in resource) return resource.text
    return readContent({parts: [{mediaType: resource.mimeType ?? 'application/octet-stream',
      raw: resource.blob, filename: 'native-attachment'}]})!
  }
  if (new MediaType(content.mimeType).type !== content.type) throw new Error('Native media type does not match its content')
  return readContent({parts: [{mediaType: content.mimeType, raw: content.data, filename: 'native-' + content.type}]})!
}

// A path inside the working folder reads relative to it, where the agent runs:
// the folder itself is ".", anything in it is its path from there. Windows paths
// match either separator and any case. Original updates keep the exact paths.
export function workingFolder(cwd: string): (text: string) => string {
  const parts = cwd.split(/[\\/]+/u).filter(Boolean)
  if (!parts.length) return text => text
  const root = (cwd.startsWith('/') ? '/' : '') + parts.map(part => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('[\\\\/]+')
  // The folder itself, with or without a trailing separator, reads as "."; a
  // path inside it loses the folder and its separator.
  const pattern = new RegExp(root + '(?:([\\\\/]+)(?!["\'\\s]|$)|[\\\\/]*(?=["\'\\s]|$))', /^[a-z]:$/iu.test(parts[0]!) ? 'giu' : 'gu')
  return text => text.replace(pattern, (_: string, inside?: string) => inside ? '' : '.')
}

const statuses: Readonly<Record<string, ReportStatus>> = {pending: 'pending', in_progress: 'running', completed: 'completed', failed: 'failed'}
const status = (value: string | undefined): ReportStatus => value === undefined ? 'unknown' : statuses[value] ?? 'unknown'

// ACP patches are reduced once at their protocol owner. Live output and imported
// history use the same common report; original updates remain separate evidence.
export class ACPReports {
  readonly #prefix: string
  readonly #limit: number
  readonly #reports = new Map<string, {report: ActivityReport; codeAbbreviated: boolean}>()
  readonly #place: (text: string) => string
  constructor(prefix: string, limit: number, cwd: string) {this.#prefix = prefix; this.#limit = limit; this.#place = workingFolder(cwd)}
  /** Whether this tool call is already shown to the person as a step of the work. */
  reported(toolCallId: string): boolean {return this.#reports.has(toolCallId)}
  update(update: SessionUpdate): ActivityReport | undefined {
    if (update.sessionUpdate !== 'plan' && update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return
    let abbreviated = false
    const clip = (value: string, limit: number) => {if (value.length <= limit) return value; abbreviated = true; return value.slice(0, limit)}
    if (update.sessionUpdate === 'plan') {
      const steps = update.entries.slice(0, 32).map(entry => ({text: clip(entry.content, 1024), status: status(entry.status)}))
      return {type: 'activity.report', id: this.#prefix + ':plan', title: 'Plan',
        status: update.entries.length && update.entries.every(entry => entry.status === 'completed') ? 'completed' : 'running',
        steps, abbreviated: abbreviated || update.entries.length > 32}
    }
    const held = this.#reports.get(update.toolCallId), previous = held?.report
    // Presentation is bounded, never the work: past the limit a new operation
    // keeps only its original observation and gets no derived card.
    if (!previous && this.#reports.size >= this.#limit) return
    let text = previous?.text ?? '', changes = previous?.changes ?? []
    if (update.content != null) {
      text = ''
      const next: {path: string; before: string | null; after: string}[] = []
      for (const item of update.content) {
        if (item.type === 'content' && item.content.type === 'text') text = clip(text + (text ? '\n' : '') + item.content.text, 8192)
        else if (item.type === 'diff') {
          if (next.length < 8) next.push({path: clip(this.#place(item.path), 1024), before: item.oldText == null ? null : clip(item.oldText, 4096), after: clip(item.newText, 4096)})
          else abbreviated = true
        } else abbreviated = true
      }
      changes = next
    } else abbreviated ||= previous?.abbreviated ?? false
    const title = update.title == null ? previous?.title ?? 'Agent operation' : this.#place(update.title) || 'Agent operation'
    // A native command is source, never a multi-screen card heading. Keep its
    // reported bytes independently of the compact label and partial patches.
    const command = isObject(update.rawInput) && typeof update.rawInput.command === 'string' ? this.#place(update.rawInput.command) : undefined
    const source = command ?? (update.title != null && (title.includes('\n') || title.length > 160) ? title : undefined)
    const code = source !== undefined ? {text: clip(source, 65536)} : previous?.code
    const codeAbbreviated = source !== undefined ? source.length > 65536 : held?.codeAbbreviated ?? false
    const report: ActivityReport = {type: 'activity.report', id: this.#prefix + ':tool:' + address(update.toolCallId),
      title: (title.split(/\r?\n/, 1)[0] || 'Agent operation').slice(0, 160),
      status: update.status == null ? previous?.status ?? 'unknown' : status(update.status), text, changes,
      ...(code ? {code} : {}), abbreviated: abbreviated || codeAbbreviated}
    this.#reports.set(update.toolCallId, {report, codeAbbreviated})
    return report
  }
}

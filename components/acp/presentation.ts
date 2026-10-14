import type {SessionUpdate} from '@agentclientprotocol/sdk'
import type {ActivityReport, ReportStatus} from '../../machine/ports/report.ts'
import {address} from '../../machine/memory/value.ts'
import {readContent, type Content} from '../../machine/ports/content.ts'
import {MediaType} from '../../utils/media-type.ts'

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

const statuses: Readonly<Record<string, ReportStatus>> = {pending: 'pending', in_progress: 'running', completed: 'completed', failed: 'failed'}
const status = (value: string | undefined): ReportStatus => value === undefined ? 'unknown' : statuses[value] ?? 'unknown'

// ACP patches are reduced once at their protocol owner. Live output and imported
// history use the same common report; original updates remain separate evidence.
export class ACPReports {
  readonly #prefix: string
  readonly #limit: number
  readonly #reports = new Map<string, ActivityReport>()
  constructor(prefix: string, limit: number) {this.#prefix = prefix; this.#limit = limit}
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
    const previous = this.#reports.get(update.toolCallId)
    if (!previous && this.#reports.size >= this.#limit) throw new Error('Native activity report allowance exceeded')
    let text = previous?.text ?? '', changes = previous?.changes ?? []
    if (update.content != null) {
      text = ''
      const next: {path: string; before: string | null; after: string}[] = []
      for (const item of update.content) {
        if (item.type === 'content' && item.content.type === 'text') text = clip(text + (text ? '\n' : '') + item.content.text, 8192)
        else if (item.type === 'diff') {
          if (next.length < 8) next.push({path: clip(item.path, 1024), before: item.oldText == null ? null : clip(item.oldText, 4096), after: clip(item.newText, 4096)})
          else abbreviated = true
        } else abbreviated = true
      }
      changes = next
    } else abbreviated ||= previous?.abbreviated ?? false
    const report: ActivityReport = {type: 'activity.report', id: this.#prefix + ':tool:' + address(update.toolCallId),
      title: update.title == null ? previous?.title ?? 'Agent operation' : clip(update.title || 'Agent operation', 512),
      status: update.status == null ? previous?.status ?? 'unknown' : status(update.status), text, changes, abbreviated}
    this.#reports.set(update.toolCallId, report)
    return report
  }
}

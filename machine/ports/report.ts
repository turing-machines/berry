import {hasKeys, isObject} from '../../utils/object.ts'

// Advisory output from a composition. A report is not an admitted Tool call,
// permission, file operation or evidence that an external effect succeeded.
export type ReportStatus = 'pending' | 'running' | 'completed' | 'failed' | 'unknown'
export type ActivityReport = Readonly<{
  type: 'activity.report'
  id: string
  title: string
  status: ReportStatus
  text?: string
  code?: Readonly<{text: string; language?: string}>
  steps?: readonly Readonly<{text: string; status: ReportStatus}>[]
  changes?: readonly Readonly<{path: string; before: string | null; after: string}>[]
  abbreviated?: boolean
}>

const statuses = new Set(['pending', 'running', 'completed', 'failed', 'unknown'])
const text = (value: unknown, limit: number): value is string => typeof value === 'string' && value.length <= limit

// Each update is a complete snapshot. Identity is scoped by the output source,
// never by an external identifier alone. Original Port records remain immutable.
export function readActivityReport(value: unknown): ActivityReport | undefined {
  if (!isObject(value) || value.type !== 'activity.report'
    || !hasKeys(value, ['type', 'id', 'title', 'status'], ['text', 'code', 'steps', 'changes', 'abbreviated'])
    || !text(value.id, 1024) || !value.id || !text(value.title, 512) || !value.title
    || typeof value.status !== 'string' || !statuses.has(value.status)
    || value.text !== undefined && !text(value.text, 8192)
    || value.abbreviated !== undefined && typeof value.abbreviated !== 'boolean') return undefined
  if (value.code !== undefined && (!isObject(value.code) || !hasKeys(value.code, ['text'], ['language'])
    || !text(value.code.text, 65536) || value.code.language !== undefined && !text(value.code.language, 64))) return undefined
  if (value.steps !== undefined && (!Array.isArray(value.steps) || value.steps.length > 32 || value.steps.some(step =>
    !isObject(step) || !hasKeys(step, ['text', 'status']) || !text(step.text, 1024)
    || typeof step.status !== 'string' || !statuses.has(step.status)))) return undefined
  if (value.changes !== undefined && (!Array.isArray(value.changes) || value.changes.length > 8 || value.changes.some(change =>
    !isObject(change) || !hasKeys(change, ['path', 'before', 'after']) || !text(change.path, 1024)
    || change.before !== null && !text(change.before, 4096) || !text(change.after, 4096)))) return undefined
  return value as ActivityReport
}

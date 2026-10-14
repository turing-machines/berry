import {address, encode, type Json} from '../../machine/memory/value.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {readContent, type Part} from '../../machine/ports/content.ts'
import {isObject} from '../../utils/object.ts'

const generation = new Set(['generate_video', 'generate_video_batch', 'generate_image', 'generate_image_batch'])
const pending = new Set(['pending', 'queued', 'in_progress', 'processing'])
const terminal = new Set(['completed', 'failed', 'cancelled'])
const completion = 'Berry waits for these original Higgsfield jobs and returns their terminal results and attachments in this call. No follow-up polling or display call is required. Cancellation stops local observation; it does not confirm provider cancellation. '
type Job = {index: number; job_id: string; model?: string}

function data(result: ToolResult): Record<string, Json> | undefined {
  if (!isObject(result.content) || !Array.isArray(result.content.parts)) return undefined
  for (const part of result.content.parts) if (isObject(part) && typeof part.text === 'string') {
    try {const value: unknown = JSON.parse(part.text); if (isObject(value)) return value as Record<string, Json>} catch { /* Other provider prose remains in the result. */ }
  }
  return undefined
}

// The website's business job protocol belongs here. MCP owns transport and its
// original receipts; Control owns the one admitted call and its deadline. Each
// observation has a stable sub-operation ID, so recovery reuses receipts and
// never submits another generation or infers a provider cancellation.
export function higgsfieldJobs(binding: Binding, clock: Clock): Binding {
  if (!('tool' in binding) || !binding.tool.catalog) throw new Error('Higgsfield jobs require their MCP supplier')
  const supplier = binding.tool, catalog = supplier.catalog!
  return {...binding, version: address({implementation: 'higgsfield-jobs-v1', supplier: binding.version}), tool: {...supplier, catalog: {
    ...(catalog.ready ? {ready: catalog.ready.bind(catalog)} : {}),
    list: () => catalog.list().map(entry => generation.has(entry.definition.name)
      ? {...entry, definition: {...entry.definition, description: completion + entry.definition.description}} : entry),
    resolve: (selection, definition) => {
      if (!generation.has(definition.name)) return catalog.resolve(selection, definition)
      if (!definition.description.startsWith(completion)) return undefined
      const original = catalog.resolve(selection, {...definition, description: definition.description.slice(completion.length)})
      if (!original) return undefined
      const execute: Tool['execute'] = async (args, call) => {
        const {port, ...internal} = call
        const observer = () => {
          const entry = catalog.list().find(item => item.definition.name === 'jobs_wait')
          return entry && catalog.resolve(entry.selection, entry.definition)
        }
        // Refuse before a new charge if this configured connection cannot join
        // the job. A quotation/choice without a job is returned unchanged.
        if (!observer()) throw new Error('Higgsfield jobs_wait is unavailable; this attempt has not submitted a generation. Any earlier submission remains retained.')
        const submitted = await original.execute(args, internal)
        if (submitted.isError || submitted.retry) return submitted
        const receipt = data(submitted)
        const batch = definition.name.endsWith('_batch')
        const submittedJobs = batch ? receipt?.jobs : receipt?.results
        if (!Array.isArray(submittedJobs) || !submittedJobs.length) return submitted
        if (submittedJobs.length > 12) throw new Error('Higgsfield returned too many jobs; original receipt is retained')
        const jobs: Job[] = submittedJobs.map((item, index) => {
          const id = isObject(item) ? item[batch ? 'job_id' : 'id'] : undefined
          if (!isObject(item) || typeof id !== 'string' || !id || (!batch && (typeof item.model !== 'string' || !item.model)) || typeof item.status !== 'string'
            || batch && (!Number.isSafeInteger(item.index) || Number(item.index) < 0)
            || !pending.has(item.status) && !terminal.has(item.status)) throw new Error('Higgsfield job receipt is unrecognized; do not repeat the submission')
          return {index: typeof item.index === 'number' && Number.isSafeInteger(item.index) && item.index >= 0 ? item.index : index, job_id: id,
            ...(typeof item.model === 'string' ? {model: item.model} : {})}
        })
        if (new Set(jobs.map(job => job.index)).size !== jobs.length || new Set(jobs.map(job => job.job_id)).size !== jobs.length)
          throw new Error('Higgsfield returned duplicate job identities; original receipt is retained')
        for (let index = 0; index < 4096; index++) {
          call.signal.throwIfAborted()
          const wait = observer()
          if (!wait) throw new Error('Higgsfield job observation is unavailable; original submission is retained')
          const before = clock.now()
          const result = await wait.execute({jobs: jobs.map(({index, job_id}) => ({index, job_id})), timeout_seconds: 15}, {...internal, id: call.id + '/jobs/' + index})
          if (result.isError || result.retry) return result
          const observed = data(result)
          if (!Array.isArray(observed?.jobs) || observed.jobs.length !== jobs.length) throw new Error('Higgsfield job observation is incomplete; original jobs remain retained')
          const rows = observed.jobs
          const records = jobs.map(job => {
            const row = rows.find(item => isObject(item) && item.job_id === job.job_id && item.index === job.index)
            if (!isObject(row) || typeof row.status !== 'string' || !pending.has(row.status) && !terminal.has(row.status))
              throw new Error('Higgsfield job observation does not match its original receipt')
            if (job.model !== undefined && row.model !== job.model) throw new Error('Higgsfield changed the original job model; do not regenerate')
            return row
          })
          if (records.every(row => terminal.has(String(row.status)))) {
            const parts: Part[] = []
            for (const row of records) if (row.status === 'completed') {
              if (row.type !== (definition.name.startsWith('generate_video') ? 'video' : 'image'))
                throw new Error('Higgsfield returned a different final media type; do not use an input preview or regenerate')
              if (typeof row.result_url !== 'string') throw new Error('The completed Higgsfield job has no result address; do not regenerate')
              const url = new URL(row.result_url)
              if (url.protocol !== 'https:') throw new Error('Higgsfield returned an unsupported result address; do not regenerate')
              const extension = url.pathname.split('.').at(-1)?.toLowerCase() ?? ''
              const mediaTypes: Record<string, string> = {mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp'}
              const part = {url: row.result_url, mediaType: mediaTypes[extension] ?? 'application/octet-stream'}
              readContent({parts: [part]}); parts.push(part)
            }
            if (port && parts.length) await port.emit({id: call.id + '/attachments', kind: 'message', content: {parts}})
            const partial = typeof receipt?.failed_count === 'number' && receipt.failed_count > 0
            return {isError: partial || records.some(row => row.status !== 'completed'),
              content: {parts: [{text: encode({jobs: records, all_terminal: true, ...(partial ? {submission: receipt} : {})})}, ...parts,
                ...(call.output && parts.length ? [{text: 'These attachments are already delivered to the conversation. Do not attach them again.'}] : [])]}}
          }
          // Long polling normally supplies the pacing. Bound an immediately
          // returning provider too, without spending any model requests.
          if (clock.now() - before < 500) await clock.wait(500, call.signal)
        }
        throw new Error('Higgsfield observation allowance ended; original jobs remain retained')
      }
      return {...original, definition, execute, recover: execute}
    },
  }}}
}

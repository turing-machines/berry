import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {HostStorage} from '../../host/host-storage.ts'
import {packageLimits} from '../../host/package-limits.ts'
import {decodeCallFrame} from '../../runtime/control/call/record.ts'
import {activeModelFromBody} from '../../runtime/control/call/telemetry.ts'
import {Linkage} from '../../runtime/linking/linkage.ts'
import {readTokenUsage} from '../../runtime/models/usage.ts'
import {isObject} from '../../utils/object.ts'
import {computeUsd} from './grade.ts'

export type AllowanceReceipt = Readonly<{
  sequence: number
  session: string
  id: string
  operation: string
  model: string
  basis: string
  usd: string
  inputTokens?: number
  outputTokens?: number
}>

export type RecordedModelCall = Readonly<{
  callId: string
  binding: string
  provider: string
  model: string
  kind: 'generation' | 'classification'
  status: string
  durationMs: number | null
  inputTokens: number
  cachedTokens: number
  outputTokens: number
  reasoningTokens: number
  billedUsd: number | null
  apiEquivUsd: number | null
  costBasis: 'billed-receipt' | 'openai-list-estimate' | 'catalog-fallback' | 'unpriced'
}>

export type SessionUsageSummary = Readonly<{
  sessionId: string
  calls: readonly RecordedModelCall[]
  generationCalls: number
  classificationCalls: number
  fastCalls: number
  frontierCalls: number
  inputTokens: number
  cachedTokens: number
  outputTokens: number
  reasoningTokens: number
  billedOpenRouterUsd: number
  openAIApiEquivUsd: number
  totalApiEquivUsd: number
  unpricedCalls: number
  modelDurationMs: number
  classificationDurationMs: number
}>

async function readReceipts(runDir: string): Promise<Map<string, AllowanceReceipt>> {
  const map = new Map<string, AllowanceReceipt>()
  try {
    const raw = await readFile(join(runDir, 'receipts.json'), 'utf8')
    const parsed = JSON.parse(raw) as AllowanceReceipt[]
    for (const r of parsed) {
      if (r.basis !== 'reservation') {
        map.set(`${r.session}\0${r.id}`, r)
      }
    }
  } catch {
    // Allow inspection even if receipts.json is absent.
  }
  return map
}

export async function inspectRunUsage(
  runDir: string,
  sessionIds: readonly string[],
  signal: AbortSignal,
): Promise<Map<string, SessionUsageSummary>> {
  const receipts = await readReceipts(runDir)
  const uniqueIds = [...new Set(sessionIds.filter(Boolean))]
  const summaries = new Map<string, SessionUsageSummary>()
  if (!uniqueIds.length) return summaries

  const dbPath = join(runDir, 'runtime.sqlite')
  await HostStorage.inspectStopped('compound-ai', dbPath, packageLimits.valueBytes, signal, async history => {
    const byteLimit = history.limits.valueBytes
    for (const sessionId of uniqueIds) {
      const journal = {kind: 'session' as const, id: sessionId}
      let frames
      try {
        frames = (await history.checkpoint(journal, 'complete', undefined, signal)).frames
      } catch {
        continue
      }
      const linkageRefs = new Set<string>()
      const records = []
      for (const frame of frames) {
        if (frame.entity === 'session') {
          const sessionVal = frame.content.value
          if (isObject(sessionVal) && typeof sessionVal.linkage === 'string') {
            linkageRefs.add(sessionVal.linkage)
          }
        } else if (frame.entity === 'call') {
          records.push(decodeCallFrame(frame, byteLimit))
        }
      }

      const outcomeRefs = new Set<string>()
      for (const record of records) {
        if (record.linkage) linkageRefs.add(record.linkage)
        if (record.outcome) outcomeRefs.add(record.outcome.value)
      }

      const contentRefs = [...linkageRefs, ...outcomeRefs]
      const contents = contentRefs.length ? await history.contentByRef(journal, contentRefs, signal) : new Map()

      // Decode every retained Linkage graph and collect all binding body refs.
      const bodyRefByBinding = new Map<string, string>()
      for (const ref of linkageRefs) {
        const content = contents.get(ref)
        if (!content) continue
        const decoded = Linkage.decode(content, byteLimit)
        for (const [bindingId, def] of decoded.bindings) {
          bodyRefByBinding.set(bindingId, def.body.$ref)
        }
      }

      const bodyRefs = [...new Set(bodyRefByBinding.values())]
      const bodyContents = bodyRefs.length ? await history.contentByRef(journal, bodyRefs, signal) : new Map()

      const modelByBinding = new Map<string, {provider: string; model: string; kind: 'generation' | 'classification'}>()
      for (const [bindingId, bodyRef] of bodyRefByBinding) {
        const body = bodyContents.get(bodyRef)?.value
        const active = body !== undefined ? activeModelFromBody(bindingId, body) : undefined
        if (!active) continue
        const kind = isObject(body) && (body.kind === 'classification' || typeof body.maxOutputTokens !== 'number')
          ? 'classification'
          : 'generation'
        modelByBinding.set(bindingId, {provider: active.provider, model: active.model, kind})
      }

      const calls: RecordedModelCall[] = []
      for (const record of records) {
        const meta = modelByBinding.get(record.binding)
        if (!meta) continue
        const outcomeVal = record.outcome ? contents.get(record.outcome.value)?.value : undefined
        const usage = isObject(outcomeVal) ? readTokenUsage(outcomeVal.usage) : null
        const receipt = receipts.get(`${sessionId}\0${record.id}`)
        const inputTokens = usage?.inputTokens ?? receipt?.inputTokens ?? 0
        const cachedTokens = usage?.cachedTokens ?? 0
        const outputTokens = usage ? Math.max(0, usage.totalTokens - usage.inputTokens) : (receipt?.outputTokens ?? 0)
        const reasoningTokens = usage?.reasoningTokens ?? 0
        const durationMs = record.endedAt !== undefined ? Math.max(0, record.endedAt - record.createdAt) : null

        let billedUsd: number | null = null
        let apiEquivUsd: number | null = null
        let costBasis: RecordedModelCall['costBasis'] = 'unpriced'

        if (receipt) {
          billedUsd = Number(receipt.usd)
          apiEquivUsd = billedUsd
          costBasis = 'billed-receipt'
        } else if (usage) {
          const estimated = computeUsd(meta.model, {inputTokens, cachedTokens, outputTokens})
          if (estimated !== null) {
            apiEquivUsd = estimated
            costBasis = meta.provider === 'openai' ? 'openai-list-estimate' : 'catalog-fallback'
          }
        }

        calls.push({
          callId: record.id,
          binding: record.binding,
          provider: meta.provider,
          model: meta.model,
          kind: meta.kind,
          status: record.outcome?.status ?? 'unknown',
          durationMs,
          inputTokens,
          cachedTokens,
          outputTokens,
          reasoningTokens,
          billedUsd,
          apiEquivUsd,
          costBasis,
        })
      }

      let generationCalls = 0
      let classificationCalls = 0
      let fastCalls = 0
      let frontierCalls = 0
      let inputTokens = 0
      let cachedTokens = 0
      let outputTokens = 0
      let reasoningTokens = 0
      let billedOpenRouterUsd = 0
      let openAIApiEquivUsd = 0
      let totalApiEquivUsd = 0
      let unpricedCalls = 0
      let modelDurationMs = 0
      let classificationDurationMs = 0

      for (const call of calls) {
        if (call.kind === 'classification') {
          classificationCalls++
          classificationDurationMs += call.durationMs ?? 0
        } else {
          generationCalls++
          if (call.model.includes('luna')) fastCalls++
          else frontierCalls++
        }
        inputTokens += call.inputTokens
        cachedTokens += call.cachedTokens
        outputTokens += call.outputTokens
        reasoningTokens += call.reasoningTokens
        modelDurationMs += call.durationMs ?? 0
        if (call.billedUsd !== null) billedOpenRouterUsd += call.billedUsd
        if (call.costBasis === 'openai-list-estimate' && call.apiEquivUsd !== null) openAIApiEquivUsd += call.apiEquivUsd
        if (call.apiEquivUsd !== null) totalApiEquivUsd += call.apiEquivUsd
        else unpricedCalls++
      }

      summaries.set(sessionId, {
        sessionId,
        calls,
        generationCalls,
        classificationCalls,
        fastCalls,
        frontierCalls,
        inputTokens,
        cachedTokens,
        outputTokens,
        reasoningTokens,
        billedOpenRouterUsd,
        openAIApiEquivUsd,
        totalApiEquivUsd,
        unpricedCalls,
        modelDurationMs,
        classificationDurationMs,
      })
    }
  })

  return summaries
}

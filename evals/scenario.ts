import type {Evidence, EvidenceReader} from './evidence.ts'
import type {Steps} from './steps.ts'
import type {Logger} from '../utils/log.ts'
import {capture} from '../runtime/memory/value.ts'
import {isObject} from '../utils/object.ts'
import type {InvocationContext} from '../runtime/control/executor.ts'

export type EvaluationModel = Readonly<{provider: string; model: string}>
export type EvaluationProfile = Readonly<{budgetUSD: string; direct?: EvaluationModel; callsPerInput?: number}>

export const defaultAssessmentMs = 30_000
// A long subject can finish with thousands of History records and retained values to export.
export const collectionTimeoutMs = 120_000

// A trial can still collect observations and grade them after exercise ends.
// Both the host and its outside observer allow the same finalization window.
export function trialLifetime(exerciseMs: number, assessmentMs: number) {
  return exerciseMs + collectionTimeoutMs + 5_000 + assessmentMs
}

// The experiment record and a directly invoked trial must capture the same input.
export function scenarioInput(value: unknown) {
  const input = capture(value ?? {}, Number.MAX_SAFE_INTEGER)
  if (!isObject(input)) throw new Error('Scenario input must be a JSON object')
  return input
}

export type Grade = Readonly<{
  status: 'pass' | 'fail' | 'inconclusive' | 'error'
  explanation: string
  evidence: readonly string[]
  metrics?: Readonly<Record<string, number>>
  findings?: readonly Readonly<{
    summary: string
    layer: 'runtime' | 'adapter' | 'composition' | 'client' | 'provider' | 'evaluation' | 'unknown'
    confidence: 'observed' | 'hypothesis'
    evidence: readonly string[]
  }>[]
}>

export type Grader = Readonly<{
  id: string
  version: string
  required: boolean
  /** Ordinary Berry Markdown sources, keyed by filename. Only their exports are callable by this grader. */
  routines?(signal: AbortSignal, selections?: readonly EvaluationModel[]): Promise<Readonly<Record<string, string>>> | Readonly<Record<string, string>>
  assess(evidence: EvidenceReader, signal: AbortSignal, context: Pick<InvocationContext, 'call' | 'content'>): Promise<Grade> | Grade
}>

export type TrialContext = Readonly<{
  directory: string
  workspace: string
  profile: string
  signal: AbortSignal
  deadline: number
  input: Readonly<Record<string, unknown>>
  executionProfile?: EvaluationProfile
  evidence: Evidence
  steps: Pick<Steps, 'run'>
  /** Supply only public progress or a retry already delivered on the subject's port. */
  observe?(event: {type: 'progress'; value: string} | {type: 'retry'; value: import('../runtime/control/call/notices.ts').RetryNotice}): void
  log: Logger
  collect(name: string, action: (signal: AbortSignal) => Promise<void>): void
  defer(name: string, action: () => Promise<void>): void
}>

export type Scenario = Readonly<{
  id: string
  version: string
  description: string
  boundary: 'contract' | 'api'
  modelMode: 'controlled' | 'recorded' | 'live' | 'none'
  timeoutMs: number
  assessmentTimeoutMs?: number
  resources?: readonly ('docker' | 'ssh' | 'native-harness' | 'python' | 'cli')[]
  evidenceBytes: number
  run(context: TrialContext): Promise<void>
  graders: readonly Grader[]
}>

export type CaseGrader = Pick<Grader, 'id' | 'version' | 'required'> & Readonly<{assess: string; reads: readonly string[]}>
export type PackageCase = Omit<Scenario, 'graders' | 'run'> & Readonly<{
  fixtures?: readonly {requirement: import('../runtime/memory/value.ts').Value; routine: string}[]
  input?: Readonly<Record<string, import('../runtime/memory/value.ts').Value>>
  run: string; parameters?: import('../runtime/memory/value.ts').Value; graders: readonly CaseGrader[]
}>

export function isPackageCase(value: Scenario | PackageCase): value is PackageCase {
  return typeof value.run === 'string'
}

export function scenario(value: Scenario): Scenario
export function scenario(value: PackageCase, packaged: true): PackageCase
export function scenario(value: PackageCase | Scenario, packaged: boolean): PackageCase | Scenario
export function scenario(value: PackageCase | Scenario, packaged = false): PackageCase | Scenario {
  const name = (id: unknown) => typeof id === 'string' && /^[a-z][a-z0-9._-]{0,95}$/.test(id)
  const resource = value.resources?.[0]
  const permitted = resource === 'python'
    || resource === 'cli' && value.boundary === 'api'
    || resource === 'native-harness' && value.boundary === 'api' && value.modelMode === 'live'
    || resource === 'docker' && value.boundary === 'contract' && value.modelMode !== 'live'
    || resource === 'ssh' && value.boundary === 'contract' && value.modelMode === 'none'
  if (!name(value.id) || typeof value.version !== 'string' || !value.version || typeof value.description !== 'string' || !value.description
    || !['contract', 'api'].includes(value.boundary)
    || !['controlled', 'recorded', 'live', 'none'].includes(value.modelMode)
    || value.resources !== undefined && (!Array.isArray(value.resources) || value.resources.length !== 1 || !permitted)
    || !Number.isSafeInteger(value.timeoutMs) || value.timeoutMs <= 0 || value.timeoutMs > 86_400_000
    || value.assessmentTimeoutMs !== undefined && (!Number.isSafeInteger(value.assessmentTimeoutMs) || value.assessmentTimeoutMs < 1 || value.assessmentTimeoutMs > 600000)
    || !Number.isSafeInteger(value.evidenceBytes) || value.evidenceBytes <= 0
    || (packaged ? !name(value.run) : typeof value.run !== 'function') || !Array.isArray(value.graders)
    || !value.graders.some(grader => grader?.required)
    || value.graders.some(grader => !name(grader?.id) || typeof grader.version !== 'string' || !grader.version || typeof grader.required !== 'boolean' || (packaged ? !name(grader.assess) || !('reads' in grader) || !Array.isArray(grader.reads) || grader.reads.some((key: unknown) => typeof key !== 'string' || !key) : typeof grader.assess !== 'function'))
    || new Set(value.graders.map(grader => grader.id)).size !== value.graders.length) throw new Error('Invalid evaluation scenario')
  return value
}

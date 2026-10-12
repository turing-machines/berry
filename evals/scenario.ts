import type {DesktopRuntime} from './windows/platform.ts'
import type {Evidence, EvidenceReader} from './evidence.ts'
import type {EvaluationProfile} from './profile.ts'
import type {Logger} from '../utils/log.ts'

export type Grade = Readonly<{
  status: 'pass' | 'fail' | 'inconclusive' | 'error'
  explanation: string
  evidence: readonly string[]
  metrics?: Readonly<Record<string, number>>
  findings?: readonly Readonly<{
    summary: string
    layer: 'machine' | 'adapter' | 'composition' | 'client' | 'provider' | 'evaluation' | 'unknown'
    confidence: 'observed' | 'hypothesis'
    evidence: readonly string[]
  }>[]
}>

export type Grader = Readonly<{
  id: string
  version: string
  required: boolean
  assess(evidence: EvidenceReader, signal: AbortSignal): Promise<Grade> | Grade
}>

export type TrialContext = Readonly<{
  directory: string
  desktop?: DesktopRuntime & {dependencies: string}
  workspace: string
  profile: string
  signal: AbortSignal
  deadline: number
  input: Readonly<Record<string, unknown>>
  executionProfile?: EvaluationProfile
  evidence: Evidence
  log: Logger
  collect(name: string, action: (signal: AbortSignal) => Promise<void>): void
  defer(name: string, action: () => Promise<void>): void
}>

export type Scenario = Readonly<{
  id: string
  version: string
  description: string
  boundary: 'contract' | 'api' | 'desktop'
  modelMode: 'controlled' | 'recorded' | 'live' | 'none'
  timeoutMs: number
  assessmentTimeoutMs?: number
  resources?: readonly ('docker' | 'ssh' | 'native-harness')[]
  evidenceBytes: number
  run(context: TrialContext): Promise<void>
  graders: readonly Grader[]
}>

export function scenario(value: Scenario): Scenario {
  const name = /^[a-z][a-z0-9._-]{0,95}$/
  if (!name.test(value.id) || !value.version || !value.description
    || !['contract', 'api', 'desktop'].includes(value.boundary)
    || !['controlled', 'recorded', 'live', 'none'].includes(value.modelMode)
    || value.resources !== undefined && (!Array.isArray(value.resources) || value.resources.length !== 1
      || (value.resources[0] === 'native-harness' ? value.boundary !== 'api' || value.modelMode !== 'live'
        : value.boundary !== 'contract' || value.modelMode === 'live' || !['docker', 'ssh'].includes(value.resources[0]!)
          || value.resources[0] === 'ssh' && value.modelMode !== 'none'))
    || !Number.isSafeInteger(value.timeoutMs) || value.timeoutMs <= 0 || value.timeoutMs > 86_400_000
    || value.assessmentTimeoutMs !== undefined && (!Number.isSafeInteger(value.assessmentTimeoutMs) || value.assessmentTimeoutMs < 1 || value.assessmentTimeoutMs > 600000)
    || !Number.isSafeInteger(value.evidenceBytes) || value.evidenceBytes <= 0
    || typeof value.run !== 'function' || !Array.isArray(value.graders)
    || !value.graders.some(grader => grader.required)
    || value.graders.some(grader => !name.test(grader.id) || !grader.version || typeof grader.required !== 'boolean' || typeof grader.assess !== 'function')
    || new Set(value.graders.map(grader => grader.id)).size !== value.graders.length) throw new Error('Invalid evaluation scenario')
  return value
}

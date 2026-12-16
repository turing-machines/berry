export type Track = 'audit' | 'code' | 'scientific' | 'control' | 'repository'
export type CaseKind = 'audit' | 'code' | 'oolong' | 'nolima' | 'locodiff' | 'analysis'

export type AuditQuery = Readonly<{entity: string; field: string}>
export type AuditContradiction = Readonly<{entity: string; field: string; sourceA: string; valueA: string; sourceB: string; valueB: string}>
export type AuditAuthority = Readonly<{entity: string; field: string; value: string; source: string}>
export type AuditTruth = Readonly<{
  kind: 'audit'
  queries: readonly AuditQuery[]
  contradictions: readonly AuditContradiction[]
  authoritative: readonly AuditAuthority[]
}>

export type CodeTruth = Readonly<{
  kind: 'code'
  hiddenTest: string
  totalChecks: number
}>

export type OolongTruth = Readonly<{
  kind: 'oolong'
  counts: Readonly<Record<'memory_leak' | 'deadlock' | 'clock_skew' | 'auth_bypass', number>>
  pairs: readonly (readonly [string, string])[]
  minGapDays: number
}>

export type NolimaQuestion = Readonly<{id: string; question: string}>
export type NolimaAnswer = Readonly<{id: string; expectedTokens: readonly string[]; sources: readonly [string, string]}>
export type NolimaTruth = Readonly<{
  kind: 'nolima'
  questions: readonly NolimaQuestion[]
  answers: readonly NolimaAnswer[]
}>

export type LocodiffTruth = Readonly<{
  kind: 'locodiff'
  finalState: Readonly<Record<string, string>>
  lastPatch: Readonly<Record<string, string>>
}>

export type BenchmarkCase = Readonly<{
  id: string
  track: Track
  kind: CaseKind
  description: string
  estimatedTokens: number
  prompt: string
  files: Readonly<Record<string, string>>
  truth: AuditTruth | CodeTruth | OolongTruth | NolimaTruth | LocodiffTruth
    | Readonly<{kind: 'analysis'; columns: readonly string[]; rows: readonly (readonly string[])[]}>
}>

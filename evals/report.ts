import {randomUUID} from 'node:crypto'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {EvidenceReader, Redactor, writeJson} from './evidence.ts'
import type {Grade, Grader} from './scenario.ts'

export type Assessment = Readonly<{
  id: string
  evidence: string
  revision: string
  at: string
  status: Grade['status']
  grades: readonly (Grade & Readonly<{id: string; version: string; required: boolean}>)[]
}>

export async function assess(directory: string, graders: readonly Grader[], revision: string, signal: AbortSignal,
  redactor = new Redactor()): Promise<Assessment> {
  const evidence = await EvidenceReader.open(join(directory, 'evidence'))
  await evidence.verify(signal)
  const grades: Assessment['grades'][number][] = []
  for (const grader of graders) {
    let grade: Grade
    try {
      signal.throwIfAborted()
      grade = await grader.assess(evidence, signal)
      if (!grade || !['pass', 'fail', 'inconclusive', 'error'].includes(grade.status) || typeof grade.explanation !== 'string' || !grade.explanation
        || !Array.isArray(grade.evidence) || !grade.evidence.length
        || grade.findings?.some(finding => !finding || typeof finding.summary !== 'string' || !finding.summary
          || !['machine', 'adapter', 'composition', 'client', 'provider', 'evaluation', 'unknown'].includes(finding.layer)
          || !['observed', 'hypothesis'].includes(finding.confidence) || !Array.isArray(finding.evidence) || !finding.evidence.length)
        || [...grade.evidence, ...(grade.findings ?? []).flatMap(finding => finding.evidence)]
          .some(name => !evidence.index.entries.some(entry => entry.name === name))
        || Object.values(grade.metrics ?? {}).some(value => typeof value !== 'number' || !Number.isFinite(value))) throw new Error('Grader returned an invalid result or evidence reference')
    } catch (error) { grade = {status: 'error', explanation: redactor.error(error), evidence: []} }
    grades.push({...grade, id: grader.id, version: grader.version, required: grader.required})
  }
  const required = grades.filter(grade => grade.required)
  const status = required.some(grade => grade.status === 'fail') ? 'fail'
    : required.some(grade => grade.status === 'error') ? 'error'
    : !required.length || !evidence.index.sealed || evidence.index.gaps.length || required.some(grade => grade.status === 'inconclusive') ? 'inconclusive' : 'pass'
  const result = redactor.value({id: randomUUID(), evidence: evidence.hash, revision, at: new Date().toISOString(), status, grades}) as Assessment
  await mkdir(join(directory, 'assessments'), {recursive: true})
  await writeJson(join(directory, 'assessments', result.id + '.json'), result)
  return result
}

export function summary(trials: readonly Readonly<{status: string; variant: string}>[]) {
  const counts: Record<string, number> = {}
  let consecutive = 0, variant: string | undefined
  for (const trial of trials) {
    counts[trial.status] = (counts[trial.status] ?? 0) + 1
    consecutive = trial.status === 'pass' ? (variant === trial.variant ? consecutive : 0) + 1 : 0
    variant = trial.variant
  }
  return {attempted: trials.length, counts, consecutive}
}

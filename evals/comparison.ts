import {readFile} from 'node:fs/promises'
import {isObject} from '../utils/object.ts'

// Compare retained package reports without admitting another trial or calling
// a judge. A selection can differ even when its declared suite is identical.
async function readCases(path: string, signal: AbortSignal) {
  const report: unknown = JSON.parse(await readFile(path, {encoding: 'utf8', signal}))
  if (!isObject(report) || typeof report.protocol !== 'string' || !/^[a-f0-9]{64}$/.test(report.protocol)
    || !Array.isArray(report.cases) || !Array.isArray(report.trials) || typeof report.repetitions !== 'number' || !Number.isSafeInteger(report.repetitions)
    || report.repetitions < 1 || !['pass', 'fail', 'interrupted'].includes(String(report.status)))
    throw new Error('Expected a finalized evaluation report with a recorded protocol: ' + path)
  const cases = new Map<string, {scenario: string; inputHash: string; gradingRevision: string | null; passed: number; failed: number; requested: number}>()
  const revisions = new Map<number, string>()
  for (const trial of report.trials) {
    if (!trial.assessment) continue
    const {revision} = trial.assessment, previous = revisions.get(trial.caseIndex)
    if (typeof revision !== 'string' || !revision || previous !== undefined && previous !== revision)
      throw new Error('Inconsistent grader revision in ' + path)
    revisions.set(trial.caseIndex, revision)
  }
  for (const [index, item] of report.cases.entries()) {
    if (!isObject(item) || typeof item.scenario !== 'string' || typeof item.inputHash !== 'string'
      || !/^[a-f0-9]{64}$/.test(item.inputHash) || typeof item.passed !== 'number' || typeof item.failed !== 'number'
      || !Number.isSafeInteger(item.passed) || !Number.isSafeInteger(item.failed) || item.passed < 0 || item.failed < 0
      || item.passed + item.failed > report.repetitions) throw new Error('Invalid case in ' + path)
    const key = JSON.stringify([item.scenario, item.inputHash])
    if (cases.has(key)) throw new Error('Ambiguous repeated case in ' + path + ': ' + item.scenario)
    cases.set(key, {scenario: item.scenario, inputHash: item.inputHash, gradingRevision: revisions.get(index) ?? null, passed: item.passed, failed: item.failed, requested: report.repetitions})
  }
  return {protocol: report.protocol, cases}
}

export async function compareReports(baseline: string, candidate: string, signal: AbortSignal) {
  const [before, after] = await Promise.all([readCases(baseline, signal), readCases(candidate, signal)])
  if (before.protocol !== after.protocol) throw new Error('Evaluation protocols differ. Compare revisions using the same fixtures, grader source and execution conditions.')
  const cases = [...new Set([...before.cases.keys(), ...after.cases.keys()])].map(key => {
    const a = before.cases.get(key), b = after.cases.get(key)
    if (a?.gradingRevision && b?.gradingRevision && a.gradingRevision !== b.gradingRevision)
      throw new Error('Evaluation protocols differ for ' + a.scenario + '. Use the same grader routines and models.')
    const delta = a?.gradingRevision && b?.gradingRevision && a.passed + a.failed === a.requested && b.passed + b.failed === b.requested
      ? b.passed / b.requested - a.passed / a.requested : null
    return {baseline: a ?? null, candidate: b ?? null, delta,
      change: !a || !b ? 'unmatched' : delta === null ? 'inconclusive' : delta > 0 ? 'improved' : delta < 0 ? 'regressed' : 'unchanged'}
  })
  return {baseline, candidate, protocol: before.protocol, cases}
}

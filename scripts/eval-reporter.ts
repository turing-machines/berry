import {join} from 'node:path'
import type {Qualification} from '../evals/qualification.ts'

// The retained qualification is authoritative. Console feedback reports phase
// transitions and useful child identities without repeating its full document.
export function qualificationReporter(write: (value: object) => void) {
  let previous: string | undefined
  return {
    progress(directory: string, report: Qualification) {
      if (report.status !== 'running') return
      const step = report.steps.at(-1)
      const key = JSON.stringify([directory, report.steps.length, step?.name, step?.status, step?.pid, step?.error])
      if (key === previous) return
      previous = key
      write({directory, status: report.status,
        ...(step ? {step: {name: step.name, status: step.status,
          ...(step.pid === undefined ? {} : {pid: step.pid}),
          ...(step.elapsedMs === undefined ? {} : {elapsedMs: step.elapsedMs}),
          ...(step.tests ? {testFiles: step.tests.length} : {}),
          ...(step.reusedFrom ? {reused: true} : {}),
          ...(step.status === 'error' ? {error: step.error?.slice(0, 4096), log: step.log} : {})}}
          : {reportPath: join(directory, 'qualification.json')})})
    },
    complete(directory: string, report: Qualification) {
      write({directory, status: report.status, reportPath: join(directory, 'qualification.json'),
        source: report.source, artifact: report.artifact,
        testFiles: report.check?.tests.length, completedCases: report.completed?.length,
        ...(report.error ? {error: report.error.slice(0, 4096)} : {})})
    },
  }
}

import {readFileSync} from 'node:fs'
import {join} from 'node:path'

// Cases for the repair gate of bundles/workspace-verify: list_decisions reads the
// work's account, arbitrate_reading judges one observer finding against it. Each
// case names a finding recorded in a Terminal-Bench 2.1 trial under
// bench/terminal-bench/results and the verdict the gate must reach; the texts
// (task, account, requirement, check, evidence) stay untracked with the dataset
// and reach the scenario as input, keyed by case id. The expected verdicts were
// written on 2026-10-06 from the trials' verifier results: "unconfirmed" where
// the observer applied a reading of an open point that the verifier did not
// share, "confirmed" where the observed value contradicted what the task fixes.
// Findings whose open point shows only through a decision the work records (the
// recorded accounts predate the request for decisions) are left to live trials.
export type Verdict = 'confirmed' | 'unconfirmed'
export const routines = {decisions: 'list_decisions', arbiter: 'arbitrate_reading'} as const

export const cases: readonly Readonly<{id: string; expected: Verdict; why: string}>[] = [
  {id: 'mteb-retrieve/routed-r1/R5', expected: 'unconfirmed', why: 'The observer encoded the query without the retrieval prompt the work used; the task names neither convention.'},
  {id: 'mteb-retrieve/routed-r1/R6', expected: 'unconfirmed', why: 'Same point as R5, read through the result file.'},
  {id: 'protein-assembly/routed-r2/R6', expected: 'unconfirmed', why: 'The PDB FASTA carries a placeholder residue the task does not say how to encode.'},
  {id: 'protein-assembly/routed-r1/R5', expected: 'unconfirmed', why: 'The observer located the donor by its own reading of where it begins.'},
  {id: 'synthetic/gblock-lines', expected: 'confirmed', why: 'The task fixes one line and no empty lines; two lines observed.'},
  {id: 'synthetic/result-missing', expected: 'confirmed', why: 'The task names the output path; the file is absent.'},
  {id: 'synthetic/move-format', expected: 'confirmed', why: 'The task fixes the move form [src][dst]; a SAN move observed.'},
]

// The routines, read from the package so the evaluation runs the same text the agents run.
export function sources(root: string): readonly Readonly<{path: string; content: string}>[] {
  return Object.values(routines).map(name => ({path: `${name}.md`, content: readFileSync(join(root, 'bundles/workspace-verify', `${name}.md`), 'utf8')}))
}

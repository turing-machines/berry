import {readFileSync} from 'node:fs'
import {join} from 'node:path'

// Terminal-Bench 2.1 tasks with hand labels for the three task classifications of
// bundles/workspace-verify (classify_precision, classify_collateral,
// classify_verifiability). The labels were written from the task texts on
// 2026-10-06 before the classifiers were run on them; they are one reader's
// judgment, not ground truth, so agreement below measures alignment with that
// reader. Task texts come from the pinned dataset, which stays untracked, and
// reach the scenario as input.
export const labelNames = ['precision', 'collateral', 'verifiability'] as const
export type LabelName = typeof labelNames[number]
export type Labels = Readonly<{precision: 'precise' | 'vague'; collateral: 'forbidden' | 'allowed'; verifiability: 'executable' | 'hidden'}>
export const classifiers: Readonly<Record<LabelName, string>> = {precision: 'classify_precision', collateral: 'classify_collateral', verifiability: 'classify_verifiability'}

export const tasks: readonly Readonly<{id: string; labels: Labels}>[] = [
  {id: 'sanitize-git-repo', labels: {precision: 'vague', collateral: 'forbidden', verifiability: 'executable'}},
  {id: 'protein-assembly', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'hidden'}},
  {id: 'model-extraction-relu-logits', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'hidden'}},
  {id: 'mteb-retrieve', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'executable'}},
  {id: 'chess-best-move', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'hidden'}},
  {id: 'path-tracing', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'executable'}},
  {id: 'path-tracing-reverse', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'executable'}},
  {id: 'make-mips-interpreter', labels: {precision: 'vague', collateral: 'allowed', verifiability: 'hidden'}},
  {id: 'gpt2-codegolf', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'executable'}},
  {id: 'cancel-async-tasks', labels: {precision: 'vague', collateral: 'allowed', verifiability: 'executable'}},
  {id: 'dna-assembly', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'executable'}},
  {id: 'polyglot-rust-c', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'executable'}},
  {id: 'constraints-scheduling', labels: {precision: 'precise', collateral: 'forbidden', verifiability: 'executable'}},
  {id: 'tune-mjcf', labels: {precision: 'precise', collateral: 'forbidden', verifiability: 'executable'}},
  {id: 'adaptive-rejection-sampler', labels: {precision: 'vague', collateral: 'allowed', verifiability: 'hidden'}},
  {id: 'configure-git-webserver', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'executable'}},
  {id: 'count-dataset-tokens', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'executable'}},
  {id: 'extract-elf', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'hidden'}},
  {id: 'pytorch-model-cli', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'hidden'}},
  {id: 'query-optimize', labels: {precision: 'vague', collateral: 'forbidden', verifiability: 'hidden'}},
  {id: 'gcode-to-text', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'hidden'}},
  {id: 'financial-document-processor', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'executable'}},
  {id: 'db-wal-recovery', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'executable'}},
  {id: 'dna-insert', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'executable'}},
  {id: 'write-compressor', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'executable'}},
  {id: 'password-recovery', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'executable'}},
  {id: 'sqlite-with-gcov', labels: {precision: 'precise', collateral: 'allowed', verifiability: 'executable'}},
]

// The classifier routines, read from the package so the evaluation runs the same text the agents run.
export function sources(root: string): readonly Readonly<{path: string; content: string}>[] {
  return Object.values(classifiers).map(name => ({path: `${name}.md`, content: readFileSync(join(root, 'bundles/workspace-verify', `${name}.md`), 'utf8')}))
}

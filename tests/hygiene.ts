/**
 * Structural hygiene: rules that are checks, never hopes. The project
 * speaks English — no Cyrillic in any source — and the ACI boundary
 * holds (docs/aci.md): model-emitted text parses in one module, the
 * machine's envelope spellings compose in one voice. Carved from the one
 * smoke monolith along its organ joints; run by tests/run.ts, standalone
 * with `node tests/hygiene.ts`.
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

// ── the project speaks English — no Cyrillic in any source, structurally ────

// A rule is a check, never a hope: every source tree is scanned, and one
// Cyrillic character anywhere — code, comments, docs, seed, witness string
// literals — fails the suite naming the exact file and line. Conversation
// tapes are runtime data and are not sources — the root tape lives outside
// the trees, and eval/runs holds recorded runs; nothing else is exempt.
{
  const root = join(import.meta.dirname, '..')
  const trees = ['core', 'adapters', 'indexer', 'server.ts', 'voice.ts', 'wiring.ts', 'main.ts', 'docs', 'seed', 'scripts', 'tests', 'eval', 'app/src', 'app/App.tsx', 'README.md']
  const artifacts = new Set([join(root, 'eval/runs')])
  const offenders: string[] = []
  const scan = (path: string): void => {
    if (artifacts.has(path)) return
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path)) scan(join(path, name))
      return
    }
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/[\u0400-\u04FF]/.test(line)) offenders.push(`${path}:${i + 1}`)
      })
  }
  for (const t of trees) scan(join(root, t))
  assert.deepEqual(offenders, [], `the project speaks English — Cyrillic found at: ${offenders.join(', ')}`)
}

// ── the ACI boundary holds structurally (docs/aci.md) ───────────────────────

/** Every .ts file under a tree, walked; one place both pins share. */
const coreFiles = (): string[] => {
  const out: string[] = []
  const walk = (path: string): void => {
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path)) walk(join(path, name))
      return
    }
    if (path.endsWith('.ts')) out.push(path)
  }
  walk(join(import.meta.dirname, '..', 'core'))
  return out
}

// Model-emitted text enters the machine through the charitable readers or
// not at all: JSON.parse in core lives ONLY in aci/readers.ts (tryParse —
// total, never a throw into a dispatch). A second parse site is a second
// dialect, and a second dialect is where drop-to-{} bugs grow back.
{
  const offenders: string[] = []
  for (const path of coreFiles()) {
    if (path.endsWith(join('aci', 'readers.ts'))) continue
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (line.includes('JSON.parse')) offenders.push(`${path}:${i + 1}`)
      })
  }
  assert.deepEqual(
    offenders,
    [],
    `model text parses through aci/readers.ts alone — JSON.parse found at: ${offenders.join(', ')}`,
  )
}

// The machine's own envelope spellings are composed in ONE voice: the
// `[process …]` construction lives only in aci/protocol.ts, beside its one
// reader (settles) — an organ minting its own spelling is how a projection
// grows a sibling rule and the probe avalanche returns. Teaching prose may
// QUOTE a spelling (the vocabulary does); only the composing template is
// pinned.
{
  const offenders: string[] = []
  for (const path of coreFiles()) {
    if (path.endsWith(join('aci', 'protocol.ts'))) continue
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (line.includes('[process ${')) offenders.push(`${path}:${i + 1}`)
      })
  }
  assert.deepEqual(
    offenders,
    [],
    `the process envelope is spelled by aci/protocol.ts alone — a composer found at: ${offenders.join(', ')}`,
  )
}


/**
 * The project speaks English — no Cyrillic in any source, structurally.
 * Carved from the one smoke monolith along its organ joints; run by
 * tests/run.ts, standalone with `node tests/hygiene.ts`.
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


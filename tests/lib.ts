import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { STOCK_SEED, materializeSeed, readSeed } from '../adapters/seed.ts'
import type { Args, Peripheral, StepOutput } from '../core/ports.ts'
import type { Tape } from '../core/tape.ts'
import { spoken } from '../core/aci/window.ts'

/**
 * The shared instruments of the witness suite — and nothing else: no
 * shared machine, no shared tape, no shared temp home. Every suite file
 * builds its own world (its own mkdtemp, its own stores), so files run
 * in any order and one alone; only the pure helpers live here.
 */

/** A scripted processor: each step is the next entry — exhaustion is a fault. */
export const script = (steps: StepOutput[]) => {
  let i = 0
  return () => {
    assert.ok(i < steps.length, 'script exhausted')
    return steps[i++]!
  }
}

export const call = (id: string, tool: string, args: unknown) => ({
  id,
  tool,
  args: JSON.stringify(args),
})

/** Wait for a fact to land on the tape — daemons settle on their own clock. */
export const until = async (cond: () => boolean, what: string, ms = 8_000) => {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

/** Drive a pipe the way a caller does: open, collect, resolve at the exit. */
export const exec = (p: Peripheral, tool: string, text: string, args: Args) =>
  new Promise<string>((resolve, reject) => {
    let out = ''
    p.open(tool, text, args, {
      chunk: (t) => (out += t),
      exit: (e) =>
        e.code === 0
          ? resolve(out || '(no output)')
          : reject(new Error(`${e.cause ?? `exit code ${e.code}`}${out ? `\n${out}` : ''}`)),
    })
  })

/**
 * What a result answered: its inline output, or — a clean merge — the
 * quoted callee tip, through the same readers every projection runs.
 */
export const answered = (t: Tape, result: { payload: any; parents: string[] }): string =>
  result.payload.output !== undefined
    ? String(result.payload.output)
    : (spoken(t, result.parents[1]!) ?? '')

// The stock seed, materialized once into a scratch home and read back —
// seedText hands any witness a stock tool's text without a machine.
const seed = readSeed(materializeSeed(STOCK_SEED, mkdtempSync(join(tmpdir(), 'berry-seed-'))))
export const seedText = (key: string) =>
  Buffer.from(seed.find((s) => s.key === key)!.text!.data, 'base64').toString()

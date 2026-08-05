import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { FsBlobStore } from './adapters/blobs.ts'
import { clockDevice } from './adapters/clock.ts'
import { DeviceBus, type DeviceRun } from './adapters/devices.ts'
import { nodeDefer } from './adapters/defer.ts'
import { Secrets, redact } from './adapters/env.ts'
import { FsRegisterStore } from './adapters/registers.ts'
import { JsonlStore } from './adapters/jsonl-store.ts'
import { lockTape } from './adapters/lock.ts'
import { OpenRouterProvider } from './adapters/openrouter.ts'
import { STOCK_SEED, materializeSeed, readSeed } from './adapters/seed.ts'
import { sha256 } from './adapters/sha256.ts'
import { ShellPeripheral } from './adapters/shell.ts'
import { boot } from './core/genesis.ts'
import { Machine } from './core/machine.ts'
import type { Context, Trace } from './core/ports.ts'
import { Tape } from './core/tape.ts'
import { stringify } from './core/aci/window.ts'

/**
 * The composition root: the one place that knows which adapter fills which
 * port. Everything above it sees only the core.
 */

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`

const summarize = (args: Record<string, unknown>) =>
  Object.entries(args)
    .map(([k, v]) => `${k}: ${String(stringify(v)).replace(/\s+/g, ' ').slice(0, 40)}`)
    .join(', ')

export const consoleTrace: Trace = {
  step(i: number, input: Context) {
    const size = Math.round(JSON.stringify(input).length / 1024)
    console.log(dim(`  [step ${i}: ${input.messages.length} messages, ${size}KB]`))
  },
  call(depth: number, tool: string, args: Record<string, unknown>) {
    console.log(dim(`  ${'  '.repeat(depth)}→ ${tool}(${summarize(args)})`))
  },
  result(depth: number, output: string) {
    console.log(dim(`  ${'  '.repeat(depth)}← ${output.replace(/\s+/g, ' ').slice(0, 100)}`))
  },
}

export type Berry = {
  machine: Machine
  tape: Tape
  model: string
  seeded: number
  /** Runs the register file still held at start — re-stepped, not lost. */
  resumed: string[]
  /** The device bus registry: the port plugs hardware in here (hot-plug). */
  devices: Map<string, DeviceRun>
  /** The tape file — the single source of truth the whole world derives from. */
  file: string
  /**
   * THE machine's redactor — host credentials plus the environment file,
   * live. Every boundary the port owns (user input, blob egress, voice)
   * must scrub by this one, never the bare host-env function: a secret
   * declared at runtime is invisible to the latter.
   */
  redact: (text: string) => string
}

export function createBerry(opts: { home?: string; quiet?: boolean } = {}): Berry {
  // ONE directory is one machine: the home holds the tape and its
  // sidecars (the machine itself — the operator's artifact), the seed
  // (its editable firmware) and the workshop (its tools' cwd). Copy the
  // home and you have moved the machine; wipe it and a stock one boots.
  const home = opts.home ?? process.env.BERRY_HOME ?? join(process.cwd(), '.berry')
  const file = join(home, 'tape.jsonl')
  // The home exists before anything claims a place in it — the lock is
  // the first claimant, and it cannot land in a directory that is not there.
  mkdirSync(home, { recursive: true })

  // One core per tape; every other process talks through the port.
  lockTape(file)

  const tape = new Tape(
    new JsonlStore(file),
    sha256,
    new FsRegisterStore(file + '.regs'),
    new FsBlobStore(file + '.blobs'),
  )
  const model = new OpenRouterProvider()
  // The machine's environment: secrets.env beside the tape — the redactor
  // scrubs by it, the peripheral delivers it into every run as $NAME, and
  // sys_set("secret/<NAME>") is the door that grows it at runtime. One
  // source, three readers: the mark on the tape, the variable in the
  // environment, the file under the operator's editor are the same fact.
  const secrets = new Secrets(home)
  const redactor = (t: string) => redact(t, process.env, secrets.values())
  // The peripheral computer behind a device bus: a shebang naming attached
  // hardware runs on that device; everything else is the shell. The clock —
  // the RTC — is soldered on: every board has one. The voice hot-plugs
  // later, when the port has the hardware.
  const devices = new Map<string, DeviceRun>([['clock', clockDevice()]])
  const machine = new Machine({
    tape,
    model,
    defer: nodeDefer,
    peripheral: new DeviceBus(new ShellPeripheral(home, () => secrets.values()), devices),
    redact: redactor,
    secrets,
    trace: opts.quiet ? {} : consoleTrace,
  })

  // The reset vector, from disk: creating a machine lays the stock seed
  // into its home as plain files, and boot lands whatever lies there on
  // the tape — put, ref, set. Everything after this, the machine grows itself.
  const seedDir = materializeSeed(STOCK_SEED, home)
  const seeded = boot(machine.root, readSeed(seedDir))

  // Runs the last process left in flight re-step now: the register file
  // holds what is still owed, and a restart pays it.
  const resumed = machine.resume()
  if (resumed.length && !opts.quiet)
    console.log(dim(`  [resumed: ${resumed.join(', ')}]`))

  return { machine, tape, model: model.id, seeded, resumed, devices, file, redact: redactor }
}

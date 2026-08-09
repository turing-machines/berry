import { join } from "node:path"
import { fault } from "../core/fault.ts"
import { FileRecords } from "../adapters/storage/file-records.ts"
import { FileBlobs } from "../adapters/storage/file-blobs.ts"
import { HostComputer } from "../adapters/computer/host.ts"
import { TextBridge } from "../adapters/computer/text-bridge.ts"
import { WholeBridge } from "../adapters/computer/whole-bridge.ts"
import { FilesBridge } from "../adapters/computer/files-bridge.ts"
import { OpenRouterLlm } from "../adapters/llm/openrouter.ts"
import { Machine } from "../machine/machine.ts"
import type { MachineObserver } from "../machine/types.ts"
import { type SeedContent, } from "../machine/boot.ts"
import { seedFromDirectory } from "./seed.ts"
import type { Log } from "../ports/log.ts"
import { LogHub, parseLogDirective } from "../adapters/log/hub.ts"
import { ConsoleSink } from "../adapters/log/console.ts"
import { type Redactor, buildRedactor } from "./redaction.ts"

/**
 * Composition (§10): supplies external adapters, secrets, authority and
 * fixed operational limits — none of it portable graph state. Credentials
 * live here; their literal values are never blocks.
 */
export type WiringOptions = Readonly<{
  dataDir: string
  seedDir: string
  workspace?: string
  /** Where this machine listens — one reading of BERRY_HOST/BERRY_PORT,
   * shared by the server door and the workspace environment. */
  host: string
  port: number
  model: string
  openRouterKey?: string
  observer?: MachineObserver
  /** Credential scrubber built from the environment (§10). */
  redact: Redactor
  /** The diagnostic plane (§10), wired here because WHO may speak and how
   * loudly is composition policy — the same family as credentials and
   * capabilities, never portable graph state. */
  log: Log
}>

export const optionsFromEnv = (env: Readonly<{ [k: string]: string | undefined }>): WiringOptions => {
  const dataDir = env["BERRY_DATA"] ?? ".berry"
  const seedDir = env["BERRY_SEED"] ?? "seed"
  // An explicit IPv4 host: a bare listen(port) binds "::", which the WSL2
  // localhost relay does not forward to Windows browsers.
  const host = env["BERRY_HOST"] ?? "127.0.0.1"
  const port = Number(env["BERRY_PORT"] ?? 4626)
  const model = env["BERRY_MODEL"] ?? "anthropic/claude-sonnet-4.5"
  const redact = buildRedactor(env)
  const directive = parseLogDirective(env["LOG"])
  return {
    dataDir,
    seedDir,
    host,
    port,
    model,
    redact,
    // The console is the operator's only live window on this machine, and
    // every line on it passes the same scrubber the record plane uses.
    log: new LogHub({
      now: () => Date.now(),
      sinks: [new ConsoleSink({ redact, json: env["LOG_FORMAT"] === "json" })],
      ...directive,
    }),
    ...(env["BERRY_WORKSPACE"] !== undefined ? { workspace: env["BERRY_WORKSPACE"] } : {}),
    ...(env["OPENROUTER_API_KEY"] !== undefined ? { openRouterKey: env["OPENROUTER_API_KEY"] } : {}),
  }
}

export type Wired = Readonly<{
  machine: Machine
  seed: SeedContent
}>

export const wire = async (options: WiringOptions): Promise<Wired> => {
  if (options.openRouterKey === undefined) {
    throw fault("composition_missing_secret", {
      expected: "OPENROUTER_API_KEY in the environment",
    })
  }
  const records = await FileRecords.open(join(options.dataDir, "records"))
  const blobs = await FileBlobs.open(join(options.dataDir, "blobs"))
  const llm = new OpenRouterLlm({
    apiKey: options.openRouterKey,
    redact: options.redact,
    log: options.log,
    // How long a stream may stay ALIVE without producing anything the
    // machine can use. A live tape watched a model reason for five minutes
    // — 14k characters of it, zero output — before the default wall cut it;
    // five minutes of a spinner is not a wait, it is a hang with a timer.
    // Long enough for real thinking, short enough to be a wait.
    thinkingLimitMs: 120_000,
  })
  const computer =
    options.workspace === undefined
      ? undefined
      : new HostComputer({
          workspace: options.workspace,
          spool: join(options.dataDir, "programs"),
          // Workspace programs reach the graph through the machine's own
          // doors (§7): the one byte egress and the tree listing. The
          // address is composition's fact about the wiring, so it rides
          // the environment — a tool that must read blocks needs no
          // guessing and no second road.
          env: { BERRY_URL: `http://${options.host}:${String(options.port)}` },
        })

  const machine = new Machine({
    records,
    blobs,
    llm,
    ...(computer !== undefined ? { computer } : {}),
    config: {
      llm: { model: { provider: "openrouter", model: options.model } },
      toolStepLimit: 24,
      maxCallsPerPass: 32,
      // A tool call is a wait, not a leash: outliving this wall detaches the
      // process into a daemon instead of hanging the Head (§7).
      toolProcessBudgetMs: 60_000,
      stopGraceMs: 3000,
      bridgeFactory: (framing) =>
        framing === "whole" ? new WholeBridge() : framing === "files" || framing === "tree" ? new FilesBridge() : new TextBridge(),
      redact: options.redact,
    },
    ...(options.observer !== undefined ? { observer: options.observer } : {}),
    log: options.log,
  })
  const seed = await seedFromDirectory(options.seedDir)
  return { machine, seed }
}

import { randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { CODEC } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { FileBlobs } from "../adapters/storage/file-blobs.ts"
import { FileRecords } from "../adapters/storage/file-records.ts"
import { OpenAiChat } from "../adapters/model/openai/chat.ts"
import { OpenRouterChat } from "../adapters/model/openrouter/chat.ts"
import { AnthropicChat } from "../adapters/model/anthropic/chat.ts"
import { LogHub } from "../adapters/log/console-hub.ts"
import { HostComputer } from "../adapters/computer/host.ts"
import { FileBridge } from "../adapters/computer/file-bridge.ts"
import { LineBridge } from "../adapters/computer/line-bridge.ts"
import { COMPUTER_CAPABILITY, SIGN_CAPABILITY, SystoolTable } from "../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../machine/systools.ts"
import { computerSystools } from "../machine/computer-systools.ts"
import { signSystools } from "../machine/sign-systools.ts"
import { DEFAULT_GRACE_MS, DEFAULT_INLINE_FRAME_BYTES, ProcessManager } from "../machine/process-manager.ts"
import { CastRegister } from "../machine/display/cast.ts"
import { AttachRegister } from "../machine/display/attach.ts"
import { StreamRegister } from "../machine/display/stream.ts"
import { LivePump } from "../machine/live.ts"
import { GeminiLive } from "../adapters/model/gemini/live.ts"
import type { Model } from "../ports/model.ts"
import { MODEL_REJECTED } from "../ports/model.ts"
import { fault } from "../core/fault.ts"
import { carrier } from "../adapters/model/carrier.ts"
import { loadCatalogDir } from "../adapters/model/catalog.ts"
import { DEFAULT_BASE_DELAY_MS, Machine } from "../machine/machine.ts"
import { DEFAULT_MEDIA_BUDGET_BYTES } from "../machine/media.ts"
import { DEFAULT_DOOR_PORT, DEFAULT_RECALL_PORT } from "../server/wire.ts"
import type { Clock } from "../ports/clock.ts"
import { foldRecordUsage } from "../core/usage.ts"
import { TokenMeter } from "../adapters/meter/token-meter.ts"
import { buildRedactor } from "./redactor.ts"
import { bakeBundle } from "./bake.ts"
import { boot } from "./boot.ts"
import { identitySigners, loadOrMintIdentity, parsePeers } from "./identity.ts"
import { renderMarkdown } from "../adapters/markdown/render.ts"
import { startHttp } from "../server/http.ts"
import { startFederationDoor } from "../server/federation.ts"
import { startRecall } from "../indexer/serve.ts"

/**
 * The composition entrypoint (§19.3): adapters, secrets, authority and
 * fixed operational limits are supplied here and only here — none of it
 * is portable graph state.
 *
 * Environment: BERRY_DIR (seed/ and .berry/ live under it), BERRY_BUNDLE
 * (a baked seed bundle to boot from; absent, the seed/ source tree is
 * baked in-process — the same bytes by construction, §19.5), BERRY_MODEL,
 * BERRY_TOKEN_BUDGET (line-lifetime token ceiling, unmetered absent),
 * OPENROUTER_API_KEY or OPENAI_API_KEY, BERRY_BASE_URL, PORT,
 * BERRY_ORIGINS (extra browser origins the HTTP door grants),
 * BERRY_FEDERATION_PORT (binds the outward closure door; closed absent),
 * BERRY_PEERS (the admitted peer keys, label:<hex>),
 * BERRY_RECALL_PORT (the recall projection's port, default 7787, "off"
 * leaves recall unseated), BERRY_EMBED_URL (a self-hosted embedding
 * server; absent seats the free trigram card), LOG, LOG_FORMAT.
 * RECALL_URL is the PROGRAM-facing seam, not a machine knob: set by the
 * operator it names an external indexer and the composition raises
 * none; otherwise the composition injects it for the in-process one.
 * BERRY_URL is the same seam for the machine's own loopback surface —
 * injected at the port fixed before the Computer seal, an operator's
 * exported value winning.
 */

/** §11.3: the seal covers the environment — a spawned program receives
 * the host's environment minus every knob this file consumes, so the
 * machine's own configuration never reaches a program: a live model
 * wrote the canonical `process.env.PORT || 3000`, inherited the
 * machine's own PORT=4400 and died EADDRINUSE against the machine's
 * door — twice, because a fallback hint can never beat an inherited
 * override it cannot see. The user's exported credentials still pass:
 * a credential in the environment plus a program is a lawful external
 * interface, and §18.2's redactor already guards the record door
 * behind it. */
const MACHINE_KNOBS = [
  "BERRY_DIR",
  "BERRY_BUNDLE",
  "BERRY_MODEL",
  "BERRY_PROVIDER",
  "BERRY_LIVE_MODEL",
  "BERRY_LIVE_LANGUAGE",
  "BERRY_BASE_URL",
  "BERRY_ORIGINS",
  "BERRY_CAST",
  "PORT",
  "LOG",
  "LOG_FORMAT",
  "OPENROUTER_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "BERRY_TOKEN_BUDGET",
  "BERRY_FEDERATION_PORT",
  "BERRY_PEERS",
  "BERRY_RECALL_PORT",
  "BERRY_EMBED_URL",
] as const

/** The program-facing seams — consumed here only to be RE-STATED for
 * programs with the operator's exported value winning (§21/§10.6);
 * they stay visible through the seal by that law. */
const PROGRAM_SEAMS = ["BERRY_URL", "RECALL_URL"] as const

type MachineKnob = (typeof MACHINE_KNOBS)[number] | (typeof PROGRAM_SEAMS)[number]

/** The ONE environment reader: a knob consumed anywhere below must
 * stand in the table above, or tsc refuses the read — the seal
 * subtracts the table whole, so consumption and subtraction cannot
 * drift apart (BERRY_CAST was once read here yet absent from the
 * subtraction list, and every spawned program inherited the machine's
 * own cast knob). */
const knob = (name: MachineKnob): string | undefined => process.env[name]

export const programEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([key]) => !(MACHINE_KNOBS as readonly string[]).includes(key)))

/** §10.14/§19.3: the host's own civil clock — the epoch instant plus
 * the local UTC offset at that instant, so DST shifts follow the
 * host. An IMPLEMENTATION, so it lives in the assembly root, not in
 * the port file that states the boundary. */
const hostClock: Clock = () => {
  const now = new Date()
  return { epochMs: now.getTime(), offsetMinutes: -now.getTimezoneOffset() }
}

export const run = async (): Promise<void> => {
  const dir = knob("BERRY_DIR") ?? "."
  const model = knob("BERRY_MODEL")
  const apiKey = knob("OPENROUTER_API_KEY") ?? knob("OPENAI_API_KEY")
  // §18.2/§11.16: the one composition redactor — built from every
  // credential-shaped environment value, passed to each door a live
  // value could cross: log lines, process frames entering the record,
  // the composed ModelContext leaving for a provider.
  const redactor = buildRedactor(process.env)
  // §18.4: LOG dials the levels.
  const logLevels = knob("LOG")
  const hub = new LogHub({
    ...(logLevels === undefined ? {} : { levels: logLevels }),
    ...(knob("LOG_FORMAT") === "json" ? { format: "json" as const } : {}),
    redact: (line) => redactor.text(line),
  })
  const berryLog = hub.channel("berry")
  if (model === undefined || apiKey === undefined) {
    berryLog.error("boot refused", { expected: "BERRY_MODEL and OPENROUTER_API_KEY (or OPENAI_API_KEY)" })
    process.exitCode = 1
    return
  }
  // §17.1: each key mounts its provider's adapter — OpenRouter's
  // model-zoo absorbers never ride along to api.openai.com. The
  // DEFAULT provider follows BERRY_PROVIDER when stated, else the
  // mounted keys (openrouter first); model/config selects among ALL
  // mounted providers (§10.18) whatever the default.
  const provider =
    knob("BERRY_PROVIDER") ?? (knob("OPENROUTER_API_KEY") !== undefined ? "openrouter" : "openai")
  const baseURL = knob("BERRY_BASE_URL")

  const blobs = await FileBlobs.open(join(dir, ".berry", "blobs"))
  const records = await FileRecords.open(join(dir, ".berry", "records"), blobs)
  // §15 sys_sign/§19.3: the identity key — minted once beside the store,
  // a composition secret used, never seen; its public part is this
  // machine's name among peers. The grant follows the key.
  const signers = identitySigners(await loadOrMintIdentity(join(dir, ".berry", "identity.key")))
  const table = SystoolTable.build(new Set([COMPUTER_CAPABILITY, SIGN_CAPABILITY]))
  // §19.5: boot consumes only the baked byte form; the in-process bake
  // of the source tree emits the identical bytes, so the two roads are
  // one bundle. The tip in the log IS the seed version.
  const bundlePath = knob("BERRY_BUNDLE")
  const bundle =
    bundlePath !== undefined ? new Uint8Array(await readFile(bundlePath)) : (await bakeBundle(join(dir, "seed"))).bytes
  const seeded = await boot(records, blobs, bundle)
  berryLog.info("booted", { dir, bundle: seeded })

  // §10.20: the meter — the seed is the record's own usage fold, so the
  // gauge and the gate survive restart from evidence alone; the ceiling
  // (BERRY_TOKEN_BUDGET, raw tokens) bounds the LINE's lifetime spend —
  // absent, the machine meters without limiting. A hosted composition
  // replaces the TokenMeter with its billing client; nothing else moves.
  const bootSnapshot = await records.snapshot()
  const recorded = foldRecordUsage(
    (function* () {
      for (const id of bootSnapshot.blockIds()) {
        const block = bootSnapshot.block(id)
        if (block !== undefined) yield block
      }
    })(),
  )
  const budgetKnob = knob("BERRY_TOKEN_BUDGET")
  const tokenBudget = budgetKnob === undefined ? null : Number(budgetKnob)
  const meter = new TokenMeter({
    seed: recorded.input + recorded.output,
    budget: tokenBudget !== null && Number.isFinite(tokenBudget) && tokenBudget > 0 ? tokenBudget : null,
  })

  // §19.3: the fixed operational limits — every knob the machine runs
  // under is named in this one block. A number a machine module also
  // defaults is IMPORTED from its one home there, never restated: two
  // spellings of one limit can silently disagree.
  const limits = {
    toolProcessBudgetMs: 60_000, // §11.12: a Computer-backed call detaches here
    passCallLimit: 16, // §17 Priors 5: overflow lands as one inert record
    // §9.5: the fallback ceiling, the measure (canonical chars) and the
    // conversion — 3 chars per token is deliberately conservative
    // against real prose (~4), so the model-derived ceiling also
    // reserves generation room.
    budget: { max: 400_000, sizeOf: (block: Block) => CODEC.text(block.payload).length, unit: "chars", perToken: 3 },
    mediaBudgetBytes: DEFAULT_MEDIA_BUDGET_BYTES, // §10.5: one materialized media unit's ceiling
    baseDelayMs: DEFAULT_BASE_DELAY_MS, // §10.13: the failure ladder's base silent delay
    graceMs: DEFAULT_GRACE_MS, // §11.4: the stop sequence's grace before escalation
    launchWindowMs: 1000, // §11.5: the spawn ack waits out the launch watch — a launch death lands before the call settles
    inlineFrameBytes: DEFAULT_INLINE_FRAME_BYTES, // §11.7: inline process text is context material; larger is bytes, blob-first
  }
  const { graceMs, launchWindowMs, inlineFrameBytes, ...machineLimits } = limits

  // §21 Recall: the projection's seat, decided BEFORE the Computer
  // seals the program environment. An operator-run indexer (RECALL_URL
  // already exported) wins and the composition raises none; otherwise
  // the port is fixed here (default 7787, "off" unseats recall) so the
  // programs' RECALL_URL and the service bind cannot disagree.
  const recallKnob = knob("BERRY_RECALL_PORT")
  const recallPort = knob("RECALL_URL") !== undefined || recallKnob === "off" ? undefined : Number(recallKnob ?? DEFAULT_RECALL_PORT)
  // §10.6: the surface port, fixed before the same seal for BERRY_URL.
  const port = Number(knob("PORT") ?? DEFAULT_DOOR_PORT)
  // §12.8: ONE statement of the machine's own door — the address sealed
  // into every program's BERRY_URL and the base attach provisioning
  // hands capabilities from; two spellings here would let a program and
  // its provisioned wire disagree about the same machine.
  const doorUrl = knob("BERRY_URL") ?? `http://127.0.0.1:${port}`

  // §11.3: the host Computer operates inside a configured workspace;
  // §12: the cast register — capability minting is composition's
  // randomness, the one law for every secret (§19.3). The cast
  // transport is STRICTLY OPT-IN (BERRY_CAST=on wires the register):
  // cast — the machine relaying rasterized frames — is the road of
  // last resort, and a register wired by default stood beside the
  // desktop's announced attach offer, so a model kept choosing frames
  // over the native in-dock pane (live tapes 2026-08-15). Unwired,
  // the one view admission refuses teaching the lawful roads.
  const casts =
    knob("BERRY_CAST") !== "on"
      ? undefined
      : new CastRegister({
          mint: () => randomBytes(16).toString("hex"),
          // §19.3/§10.14: the display registers' time sense is supplied
          // HERE — an ambient Date.now default once ran production on a
          // second clock the witnesses never saw.
          now: () => Date.now(),
          // §11.16: the record plane learns every live token — a frame
          // that carries one lands a mask, never the capability.
          conceal: (name, token) => redactor.learn(name, token),
          log: hub.channel("machine.cast"),
        })
  // §12: the attach register — the client-hosted road's relay, the
  // same minting law; host presence invalidates the same /processes
  // projection a view change does (§12.12: presence is evidence).
  const attaches = new AttachRegister({
    mint: () => randomBytes(16).toString("hex"),
    now: () => Date.now(),
    conceal: (name, token) => redactor.learn(name, token),
    changed: (head) => machine.observation.processesChanged(head),
    log: hub.channel("machine.attach"),
  })
  // docs/LIVE.md: the stream register — a live head's byte wire, the
  // same minting law. Always wired: the door follows the MODALITY (a
  // head whose resolved model streams gains a session), so a
  // composition without a live model simply never provisions one.
  const streams = new StreamRegister({
    mint: () => randomBytes(16).toString("hex"),
    conceal: (name, token) => redactor.learn(name, token),
    changed: (head) => machine.observation.processesChanged(head),
    log: hub.channel("machine.stream"),
  })

  // §11.6: composition supplies newline framing; §7.5: delivery wakes.
  let machine: Machine
  const manager = new ProcessManager({
    ...(casts === undefined ? {} : { casts }),
    attaches,
    records,
    blobs,
    // §11.3: the workspace is the model's, not machine-lived — it sits BESIDE
    // .berry, so the machine's own record store is never one hop from a
    // spawned program's cwd (the industry floor: orchestrator state never
    // lives next to the workspace).
    computer: new HostComputer({
      workspace: join(dir, "workspace"),
      // §11.3/§10.6: BERRY_URL names the machine's own loopback surface
      // — the read doors a program may lawfully fetch (the same doors a
      // page fetches same-origin). The port is fixed BEFORE this seal
      // so the injected address and the service bind cannot disagree; a
      // program once guessed 7464, died exit 7 and hunted the
      // environment for its own machine's door. An operator's exported
      // BERRY_URL wins, the same seam law RECALL_URL follows.
      env: {
        ...programEnv(process.env),
        BERRY_URL: doorUrl,
        ...(recallPort === undefined ? {} : { RECALL_URL: `http://127.0.0.1:${recallPort}` }),
      },
    }),
    // §12.8: attach provisioning builds the drive wire and guard URLs
    // from the same one door statement.
    doorUrl,
    bridge: (kind) => (kind === "file" ? new FileBridge() : new LineBridge()), // §11.7: the boundary selects the framing
    graceMs,
    launchWindowMs,
    inlineFrameBytes,
    // §11.17: the composition's own listeners — a live-view declaration
    // naming one refuses; only composition knows what it binds.
    reservedViewOrigins: [
      `http://127.0.0.1:${port}`,
      `http://localhost:${port}`,
      ...(recallPort === undefined ? [] : [`http://127.0.0.1:${recallPort}`, `http://localhost:${recallPort}`]),
    ],
    viewChanged: (head) => machine.observation.processesChanged(head), // §11.17: one invalidation road
    wake: (head) => machine.wake(head),
    log: hub.channel("machine.process"),
    redact: redactor, // §11.16: a secret value never becomes a block
  })
  // §10.18/§10.22 THE REGISTRY IS A TABLE: every credentialed adapter
  // mounts under its provider slug — a third provider is one map
  // entry, never a new routing branch. The router delegates by the
  // ref's provider; the card and the catalog union ride the same
  // table; a selection naming an unmounted provider is unadmitted at
  // the write (checkProvider), so the router's own miss is
  // deterministic conduct, never transport.
  // §10.22: the catalog sheets — the declarative half of the card
  // knowledge, loaded once from `catalog/*.yaml` and handed to each
  // adapter as its family table; a missing directory degrades to live
  // discovery alone.
  const sheets = await loadCatalogDir(join(dir, "catalog"), hub.channel("model.catalog"))
  const sheetOf = (named: string) => {
    const sheet = sheets.get(named)
    return sheet === undefined ? {} : { sheet }
  }
  const openrouterKey = knob("OPENROUTER_API_KEY")
  const openaiKey = knob("OPENAI_API_KEY")
  const geminiKey = knob("GEMINI_API_KEY")
  const adapters = new Map<string, Model>()
  if (openrouterKey !== undefined) {
    adapters.set("openrouter", new OpenRouterChat({ apiKey: openrouterKey, ...(baseURL === undefined ? {} : { baseURL }), ...sheetOf("openrouter"), log: hub.channel("model.openrouter") }))
  }
  if (openaiKey !== undefined) {
    adapters.set("openai", new OpenAiChat({ apiKey: openaiKey, ...(baseURL === undefined ? {} : { baseURL }), ...sheetOf("openai"), log: hub.channel("model.openai") }))
  }
  const anthropicKey = knob("ANTHROPIC_API_KEY")
  if (anthropicKey !== undefined && anthropicKey !== "") {
    adapters.set("anthropic", new AnthropicChat({ apiKey: anthropicKey, ...sheetOf("anthropic"), log: hub.channel("model.anthropic") }))
  }
  if (geminiKey !== undefined && geminiKey !== "") {
    adapters.set("gemini", new GeminiLive({ apiKey: geminiKey, ...sheetOf("gemini"), log: hub.channel("model.gemini") }))
  }
  const adapterOf = (named: string): Model => {
    const held = adapters.get(named)
    if (held === undefined) {
      throw fault(MODEL_REJECTED, { provider: named, expected: `a mounted provider: ${[...adapters.keys()].join(", ")}` })
    }
    return held
  }
  const registryLog = hub.channel("model.registry")
  const registry: Model = {
    generate: (config, context, signal) => adapterOf(config.model.provider).generate(config, context, signal),
    card: (ref) => adapters.get(ref.provider)?.card?.(ref) ?? Promise.resolve(undefined),
    // One adapter's failed catalog never empties the union — the loss
    // is logged, never silent, and the rest of the picker stands.
    list: async () =>
      (
        await Promise.all(
          [...adapters].map(([named, held]) =>
            Promise.resolve(held.list?.() ?? []).catch((cause: unknown) => {
              registryLog.warn("a provider catalog failed — its models are absent from the picker", { provider: named, cause: String(cause) })
              return []
            }),
          ),
        )
      ).flat(),
    // The registry's surface is TOTAL: `live` always declares, and a
    // provider without the dialect refuses teachably inside it — the
    // old absent-method special case for the zero-live composition was
    // a patch; the card discriminant (§10.22) is the one capability
    // answer and it never read method presence.
    live: (config, context, signal) => {
      const held = adapterOf(config.model.provider)
      if (held.live === undefined) throw fault(MODEL_REJECTED, { provider: config.model.provider, expected: "a provider with a live dialect (§10.21)" })
      return held.live(config, context, signal)
    },
  }
  // THE CARRIER (adapters/model/carrier.ts): the resource-delivery
  // layer over every adapter — walls, transport retries, the
  // in-stream retry statements. The machine above the port never sees
  // transport; the walls' numbers are the composition's patience,
  // wired into the layer that enforces them (§10.11).
  const models: Model = carrier(registry, { walls: { silenceMs: 60_000, progressMs: 180_000 }, log: hub.channel("model.carrier") })
  // §10.22: the catalog warms AT BOOT, in the background — the
  // picker's first open must never pay the catalog's first fetch (a
  // cold /models once held the glass behind a ten-second knife).
  // Concurrent askers share the one in-flight fetch by construction,
  // so a glass asking mid-warm waits the remainder, never a second
  // round trip; a failed warm degrades exactly as any failed catalog
  // ask (logged, uncached, re-asked) and never delays the boot.
  void models.list?.()
  // docs/LIVE.md: the live pump — pure byte-and-keyboard plumbing
  // beside the ONE stepper; a streaming model's turn is an ordinary
  // pass through the standing wire.
  // §10.21: the pump receives the dial ITSELF, never a maybe — the
  // registry above always declares it, so this narrowing states a
  // boot invariant once instead of a `!` guessing at run time.
  const dialLive = models.live
  if (dialLive === undefined) throw fault(MODEL_REJECTED, { expected: "a live-capable model surface — the registry always declares the dial (§10.21)" })
  const livePump = new LivePump({
    live: dialLive,
    streams,
    transcript: async (to, text) => {
      await machine.ingressTranscript(to, text)
    },
    log: hub.channel("machine.live"),
  })
  machine = new Machine({
    now: () => Date.now(), // §19.3/§10.14: the machine's one time sense, stated here
    records,
    blobs,
    model: models,
    config: { model: { provider, model } },
    providers: [...adapters.keys()], // §10.18: model/config selects among the mounted providers' models — the fence IS the table's keys
    pump: livePump,
    // docs/LIVE.md: the admitted streaming model, stated in every
    // brief so the dial gesture is derivable, never guessed. The
    // default is the dialect's proven family; BERRY_LIVE_MODEL
    // overrides.
    ...(!adapters.has("gemini")
      ? {}
      : {
          liveModel: {
            provider: "gemini",
            model: knob("BERRY_LIVE_MODEL") ?? "gemini-3.1-flash-live-preview",
            // The line's language, pinned MACHINE-side (BCP-47): a
            // client locale is a guess (an Electron shell answers
            // en-US whatever the caller speaks), and unpinned ASR
            // auto-detects per utterance — one Russian call drifted
            // through Japanese and Portuguese.
            ...(knob("BERRY_LIVE_LANGUAGE") === undefined ? {} : { language: knob("BERRY_LIVE_LANGUAGE") }),
          },
        }),
    table,
    handlers: { ...SYSTOOL_HANDLERS, ...computerSystools(manager, blobs), ...signSystools(signers) },
    signers: Object.keys(signers), // §15 sys_sign: an unknown signer refuses at admission
    manager,
    ...machineLimits,
    clock: hostClock, // §10.14/§19.3: the brief states the host's civil time — the machine's one time sense, supplied HERE
    workspace: resolve(join(dir, "workspace")), // §10.9: the workspace root stated in every brief — the same resolved path the Computer operates in, so no model ever guesses it
    meter, // §10.20: usage reported per pass, the gauge in the brief, the gate at the scheduler
    log: hub.channel("machine.step"),
    schedulerLog: hub.channel("machine.scheduler"),
    redact: redactor, // §11.16: no ModelContext carries a secret value
  })
  await machine.start()

  const origins = knob("BERRY_ORIGINS")
  // §12.2: the door's scrub rides with Machine's ingress (machine/ingress.ts)
  // through the redactor the Machine already holds — the HTTP surface is
  // transport only.
  const http = await startHttp({
    records,
    blobs,
    machine,
    meter, // §10.20: GET /usage serves the live reading beside the record folds
    port,
    ...(origins === undefined ? {} : { allowedOrigins: origins.split(",") }),
    log: hub.channel("server.http"),
    markdown: renderMarkdown, // §12.2/§17.1: the document reading, vendor-seated at its adapter
    ...(casts === undefined ? {} : { casts }), // §12: the /cast/ door serves the same register the manager admits into
    attaches, // §12: the /attach/ door serves the same register the manager admits into
    streams, // docs/LIVE.md: the /stream/ door serves the same register the manager provisions into
  })
  berryLog.info("listening", { url: `http://127.0.0.1:${http.port}` })
  console.log(`berry listening on http://127.0.0.1:${http.port}`)

  // §10 the outward listener: ONE door open to the network — the signed
  // closure landing, nothing else; peers are the composition authority
  // and an empty set refuses every knock (a hermit machine is lawful).
  const federationPort = knob("BERRY_FEDERATION_PORT")
  let federation: Awaited<ReturnType<typeof startFederationDoor>> | undefined
  if (federationPort !== undefined) {
    federation = await startFederationDoor({
      machine,
      port: Number(federationPort),
      peers: parsePeers(knob("BERRY_PEERS")),
      log: hub.channel("server.federation"),
    })
    berryLog.info("federation listening", { port: federation.port })
  }

  // §21 Recall: the projection beside the record — it reads the door
  // this composition just opened, never the store's private log; a
  // a failed start degrades recall (the tool teaches the road), never the
  // machine.
  let recall: Awaited<ReturnType<typeof startRecall>> | undefined
  if (recallPort !== undefined) {
    const embedUrl = knob("BERRY_EMBED_URL")
    recall = await startRecall({
      door: `http://127.0.0.1:${http.port}`,
      dir: join(dir, ".berry", "recall"),
      port: recallPort,
      ...(embedUrl === undefined ? {} : { embedUrl }),
      log: hub.channel("indexer.recall"),
    }).catch((error: Error) => {
      berryLog.error("recall failed to start", { error: String(error.message ?? error) })
      return undefined
    })
  }

  // §16.9 shutdown: SCHEDULING ENDS FIRST — a suspend drained under a
  // live scheduler once livelocked (its delivery fence-retried against
  // passes that kept winning, and a fresh model call started after the
  // signal) — then the door closes, children suspend durably, the log
  // releases its lock; boot recovery is the other half of this
  // gesture. The whole drain is BOUNDED: a wedge exits anyway, because
  // the only alternative is the SIGKILL that tears the log. A second
  // signal of the same kind bypasses the drain entirely (`once`).
  let closing = false
  const shutdown = async (signalName: string): Promise<void> => {
    if (closing) return
    closing = true
    berryLog.info("shutdown", { signal: signalName })
    setTimeout(() => {
      berryLog.error("shutdown overran; exiting", { limitMs: 8000 })
      process.exit(1)
    }, 8000)
    await machine.stop().catch(() => undefined)
    livePump.stop() // docs/LIVE.md: sever every wire; heads stay open and recover at the next boot
    await recall?.close().catch(() => undefined)
    await http.close().catch(() => undefined)
    await federation?.close().catch(() => undefined)
    // §11.13: live sessions SUSPEND — their terminal records land durably
    // before the machine exits, so the next boot revives every service
    // at the point it stopped.
    await manager.shutdown().catch(() => undefined)
    await records.close().catch(() => undefined)
    process.exit(0)
  }
  process.once("SIGINT", () => void shutdown("SIGINT"))
  process.once("SIGTERM", () => void shutdown("SIGTERM"))
}

if (process.argv[1]?.endsWith("main.ts")) {
  void run()
}

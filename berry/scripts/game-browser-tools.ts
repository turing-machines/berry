import { parseJson } from "../utils/parse-json.cjs"
import { encodeJson, type Json } from "../utils/json.ts"
import { realpathSync } from "node:fs"
import { join, resolve, sep } from "node:path"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { argumentObject, type Tool } from "../processor/invocation.ts"
import { reference, parseReference } from "../processor/references.ts"
import { openGameBrowser, gameActions, smokeActions, type BrowserResult, type GameBrowser } from "./game-browser.ts"
import { gameArtifact, type GameArtifact } from "./game-artifact.ts"
import { reviewGame, type ReviewModels } from "./game-review.ts"

export const admitGameArtifact = (memory: Memory, artifact: GameArtifact): Address => {
  const files = [...artifact.files].map(([path, data]) => ({ path, from: memory.append(data, []) }))
  return memory.append(encodeJson({ id: artifact.id, files: files.map(f => ({ path: f.path, from: reference(f.from) })) }), files.map(f => f.from))
}

export class GameBrowserTools {
  readonly tools: readonly Tool[]
  readonly observations: BrowserResult[] = []
  readonly #sessions = new Map<string, { browser: GameBrowser; artifact: Address }>()

  constructor(options: Readonly<{ workspace: string; evidence: string; chromium: string; reviewers: ReviewModels; brief: string }>) {
    const sessionSchema = { type: "string" }
    const actionsSchema = { type: "array", maxItems: 100, items: { type: "object", required: ["keys", "ms"], additionalProperties: false, properties: {
      keys: { type: "array", items: { type: "string", enum: ["Enter", "Space", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Escape", "KeyM", "KeyR"] } },
      ms: { type: "integer", minimum: 0, maximum: 2000 },
    } } } as const
    const observe = async (memory: Memory, id: string, result: BrowserResult, artifact: Address, signal?: AbortSignal) => {
      this.observations.push(result)
      const review = await reviewGame(memory, options.reviewers, result, options.brief, signal)
      const latest = result.frames.at(-1)!
      const value = { session: id, artifact: result.artifact, artifactGraph: reference(artifact), checks: result.checks, errors: result.errors.slice(-50),
        console: result.console.slice(-100), network: result.network.slice(-100), state: latest.state, observed: latest.observed, timestamp: latest.timestamp,
        visual: review.visual, audio: review.audio, observation: review.observation,
        completeLogs: "Load observation for all console levels, network, DOM, accessibility, frame history and original PNG/WAV references. This response shows only recent log entries.",
        truncated: result.truncated }
      return memory.append(encodeJson(parseJson(JSON.stringify(value)) as Json), [artifact, ...[review.observation, review.visual.evidence, review.audio.evidence].map(r => parseReference(r, "review"))])
    }
    const open = async (memory: Memory, id: string, spoken: unknown, signal?: AbortSignal) => {
      if (typeof spoken !== "string") throw new Error("browser directory is required")
      if (this.#sessions.size >= 6) throw new Error("close an existing browser session before opening more than 6")
      const path = realpathSync(resolve(options.workspace, spoken.startsWith("/workspace/") ? spoken.slice(11) : spoken))
      if (!path.startsWith(realpathSync(options.workspace) + sep)) throw new Error("browser directory escapes workspace")
      const artifact = gameArtifact(path)
      const browser = await openGameBrowser({ artifact, evidence: join(options.evidence, id.replaceAll(":", "-")), chromium: options.chromium, ...(signal ? { signal } : {}) })
      const held = { browser, artifact: admitGameArtifact(memory, artifact) }
      this.#sessions.set(id, held)
      return held
    }
    this.tools = [
      {
        definition: { name: "browser_check", description: "Run a fresh browser smoke against an immutable snapshot. Returns full-observation graph references, all console levels, native image/audio reviewer findings and behavioral checks. Does not prove full playthrough.", parameters: { type: "object", required: ["directory"], additionalProperties: false, properties: { directory: { type: "string" }, actions: actionsSchema } } },
        execute: async (memory, invocation, signal) => {
          const args = argumentObject(memory, invocation.argument, { name: "browser_check", description: "", parameters: { type: "object" } })
          const id = invocation.request + ":" + invocation.slot
          const held = await open(memory, id, args["directory"], signal)
          try { return await observe(memory, id, await held.browser.act(args["actions"] === undefined ? smokeActions : gameActions(args["actions"]), signal), held.artifact, signal) }
          finally { await held.browser.close(); this.#sessions.delete(id) }
        },
      },
      {
        definition: { name: "browser_open", description: "Open a persistent browser on an immutable game snapshot. Observe title, console, DOM, accessibility and visual review. Use browser_act with its session to continue the same game, then browser_close. Sessions expire after ten minutes; page time continues between calls.", parameters: { type: "object", required: ["directory"], additionalProperties: false, properties: { directory: { type: "string" } } } },
        execute: async (memory, invocation, signal) => {
          const args = argumentObject(memory, invocation.argument, { name: "browser_open", description: "", parameters: { type: "object" } }), id = invocation.request + ":" + invocation.slot
          const held = await open(memory, id, args["directory"], signal)
          try { return await observe(memory, id, await held.browser.act([], signal), held.artifact, signal) }
          catch (error) { await held.browser.close(); this.#sessions.delete(id); throw error }
        },
      },
      {
        definition: { name: "browser_act", description: "Apply real keyboard actions in an existing browser session and observe the same game's new state, console, screenshots and audio review. Empty actions inspect without resetting. Never changes game-internal state.", parameters: { type: "object", required: ["session", "actions"], additionalProperties: false, properties: { session: sessionSchema, actions: actionsSchema } } },
        execute: async (memory, invocation, signal) => {
          const args = argumentObject(memory, invocation.argument, { name: "browser_act", description: "", parameters: { type: "object" } })
          const id = String(args["session"]), held = this.#sessions.get(id)
          if (!held) throw new Error("browser session is absent or lost after restart; open a new session")
          return observe(memory, id, await held.browser.act(gameActions(args["actions"]), signal), held.artifact, signal)
        },
      },
      {
        definition: { name: "browser_close", description: "Close a browser session and release its resources. Evidence remains in the graph.", parameters: { type: "object", required: ["session"], additionalProperties: false, properties: { session: sessionSchema } } },
        execute: async (memory, invocation) => {
          const id = String(argumentObject(memory, invocation.argument, { name: "browser_close", description: "", parameters: { type: "object" } })["session"]), held = this.#sessions.get(id)
          if (held) { await held.browser.close(); this.#sessions.delete(id) }
          return memory.append(encodeJson({ closed: id }), [])
        },
      },
    ]
  }

  async close(): Promise<void> {
    await Promise.all([...this.#sessions.values()].map(held => held.browser.close()))
    this.#sessions.clear()
  }
}

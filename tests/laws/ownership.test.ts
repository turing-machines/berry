import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

/**
 * §20 OWNERSHIP, executable: the classes that own mutable state are an
 * exact, named list — everything else is immutable values and pure
 * functions. "Owns mutable state" is decidable here as: declares a
 * non-readonly instance property, or a readonly property initialized to
 * a mutable collection (Map/Set/array literal). Before this witness the
 * law said "exactly seven" while the tree held nine — a prose count no
 * mutation could redden.
 */

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const LAYERS = ["core", "ports", "mmi", "machine", "adapters", "server", "indexer", "composition"]

const listSources = (dir: string, out: string[] = []): readonly string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && !entry.name.startsWith(".")) listSources(join(dir, entry.name), out)
    } else if (entry.name.endsWith(".ts")) out.push(join(dir, entry.name))
  }
  return out
}

const isMutableCollection = (initializer: ts.Expression | undefined): boolean => {
  if (initializer === undefined) return false
  if (ts.isArrayLiteralExpression(initializer)) return true
  if (ts.isNewExpression(initializer) && ts.isIdentifier(initializer.expression)) {
    return initializer.expression.text === "Map" || initializer.expression.text === "Set"
  }
  return false
}

const statefulClasses = (): ReadonlyMap<string, readonly string[]> => {
  const found = new Map<string, string[]>()
  for (const layer of LAYERS) {
    for (const path of listSources(join(ROOT, layer))) {
      const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, false)
      const visit = (node: ts.Node): void => {
        if (ts.isClassDeclaration(node) && node.name !== undefined) {
          let mutable = false
          for (const member of node.members) {
            if (!ts.isPropertyDeclaration(member)) continue
            const modifiers = member.modifiers ?? []
            if (modifiers.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) continue
            const readonly = modifiers.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword)
            if (!readonly || isMutableCollection(member.initializer)) mutable = true
          }
          if (mutable) {
            const file = relative(ROOT, path).split("\\").join("/")
            const list = found.get(layer) ?? []
            list.push(`${file}#${node.name.text}`)
            found.set(layer, list)
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
  }
  for (const list of found.values()) list.sort()
  return found
}

test("§20 the mutable-state owners are exactly the named list — a new stateful class is a conscious act, never an accretion", () => {
  const found = statefulClasses()
  const expected: Readonly<{ [layer: string]: readonly string[] }> = {
    // core, ports, mmi, composition hold immutable values and
    // pure functions — no owner. (Head performs pure state transitions
    // over HeadState values; it owns nothing mutable and lawfully
    // stands outside this list.)
    machine: [
      "machine/carries.ts#Carries",
      // §12 (machine/display/): the attach and cast registers with
      // their sessions — the two relay roads' ephemeral state (frames,
      // geometry, presence, wires), dead with the process — and focus,
      // the one expiring control variable per view.
      "machine/display/attach.ts#AttachRegister",
      "machine/display/attach.ts#AttachSession",
      "machine/display/cast.ts#CastRegister",
      "machine/display/cast.ts#CastSession",
      "machine/display/focus.ts#Focus",
      // docs/LIVE.md: the stream relay — a live head's byte wire's
      // ephemeral state (the client wire, the stated physics), dead
      // with the process like every display road.
      "machine/display/stream.ts#StreamRegister",
      "machine/display/stream.ts#StreamSession",
      // docs/LIVE.md: the live pump — pure plumbing beside the ONE
      // stepper: the standing wires per head and their byte roads;
      // severed at shutdown, reopened by the next pass.
      "machine/live.ts#LivePump",
      "machine/machine.ts#Machine",
      "machine/observation.ts#Observation",
      "machine/process-manager.ts#ProcessManager",
      "machine/process-session.ts#ProcessSession",
      "machine/step-view.ts#StepView",
    ],
    // §20: adapters hold transport state — a framing buffer, a
    // connection, a persisted projection, a catalog memo, the meter.
    adapters: [
      "adapters/computer/host.ts#HostComputer",
      "adapters/computer/host.ts#HostProcess",
      "adapters/computer/line-bridge.ts#LineBridge",
      "adapters/meter/token-meter.ts#TokenMeter",
      // §10.17: the Messages-dialect stream fold — one pass's
      // accumulation, born and dying with its generate call.
      "adapters/model/anthropic/chat.ts#AnthropicFold",
      // docs/LIVE.md: the live dialect's push queue — a framing buffer
      // between vendor callbacks and the pass/byte iterables.
      "adapters/model/gemini/live.ts#Queue",
      "adapters/model/openai-wire.ts#DeltaFold",
      "adapters/model/openrouter/chat.ts#OpenRouterChat",
      "adapters/storage/file-records.ts#FileRecords",
      "adapters/storage/memory-blobs.ts#MemoryBlobs",
      "adapters/storage/memory-records.ts#MemoryRecords",
    ],
    // docs/LIVE.md: the stream door's WebRTC media transport — the
    // pacer kernel owns the outbound timeline (the continuous stream,
    // the learned reserve, the per-item delivered watermark);
    // harvested from the ratchet-machine rendering.
    server: ["server/display/pace.ts#Pacer"],
    // §21 Recall: the derived-state register beside the record.
    indexer: ["indexer/sidecar.ts#Sidecar"],
  }
  const actual = Object.fromEntries(found)
  assert.deepEqual(actual, expected)
})

test("§20 no mutable state hides at module level — a top-level `let` is shared state outside every owner, invisible to the class predicate", () => {
  // The witnessed class: `let ssrcMint = 1000` stood in server/ for a
  // release — a shared mutable counter no owner declared and the
  // class-property predicate above could never see. The predicate is
  // narrow and total: backend layers hold NO top-level `let`/`var`;
  // module constants stay values, owners stay classes.
  const offenders: string[] = []
  for (const layer of LAYERS) {
    for (const path of listSources(join(ROOT, layer))) {
      const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, false)
      for (const statement of source.statements) {
        if (!ts.isVariableStatement(statement)) continue
        const flags = statement.declarationList.flags
        const isConst = (flags & ts.NodeFlags.Const) !== 0
        if (!isConst) offenders.push(relative(ROOT, path).split("\\").join("/"))
      }
    }
  }
  assert.deepEqual(offenders, [], "top-level let/var in a backend layer — mint an owner class or derive a constant")
})

test("§19.3/§10.14 the pure layers hold no ambient time or randomness — Date.now and Math.random are composition's to supply", () => {
  // A `= Date.now` parameter default once ran production's display
  // registers on a second clock the witnesses never saw: every test
  // injected `now`, so no witness could redden. The pure layers
  // (core, ports, mmi, machine) name neither source at all; adapters
  // and server own transport and may pace themselves.
  const offenders: string[] = []
  for (const layer of ["core", "ports", "mmi", "machine"]) {
    for (const path of listSources(join(ROOT, layer))) {
      const source = readFileSync(path, "utf8")
      for (const [index, line] of source.split("\n").entries()) {
        const lead = line.trimStart()
        if (lead.startsWith("*") || lead.startsWith("/*") || lead.startsWith("//")) continue // law prose may NAME the forbidden source
        const code = line.split("//")[0] ?? ""
        if (code.includes("Date.now") || code.includes("Math.random")) {
          offenders.push(`${relative(ROOT, path).split("\\").join("/")}:${index + 1}`)
        }
      }
    }
  }
  assert.deepEqual(offenders, [], "ambient time/randomness in a pure layer — take it as an explicit constructor part")
})

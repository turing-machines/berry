import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

/**
 * The architecture wall — import DIRECTIONS as an enforced law, not a
 * convention (a wall that lives in review comments erodes one merge at a
 * time). One pass over every module, two judgments, exit 1 on any breach;
 * CI runs this beside the witnesses.
 *
 * The layers, outermost to innermost, each naming what it may know:
 *
 *   core      the machine — pure, effect-free, self-contained: imports
 *             core alone. No node:, no packages, no adapter, no app —
 *             every effect lives behind a port (core/ports.ts), and the
 *             one composition root wires the adapters in.
 *   adapters  the drivers — implement the ports: import core, adapters,
 *             node:, packages. From the port plane (root files such as
 *             voice.ts, deliberately OUTSIDE core — "no core change" is
 *             that organ's recorded law) a driver may import the CONTRACT
 *             it implements, type-only: types are erased, so no runtime
 *             arrow ever points outward. Never app, tests, scripts.
 *   app       the display — a remote projection talking to the port over
 *             the network: imports app, core (the shared readers — a
 *             display re-deriving a core predicate with its own rule is
 *             how it comes to lie about the tape) and its own packages.
 *             Never adapters, never node:, never the shell.
 *   shell     the composition plane — root *.ts, scripts/, eval/,
 *             indexer/: wires anything except app and tests.
 *   tests     the witnesses: reach anything except app.
 *
 * Cycles: a VALUE cycle is a runtime hazard and fails anywhere. Inside
 * the freeze perimeter (core + adapters) a type-only cycle fails too —
 * a knowledge loop is a knowledge loop, erased or not; above the line
 * (app) type-only back-edges are tolerated as the price of co-located
 * vocabularies.
 *
 * Inside core a SECOND wall holds — the ACI tiers (docs/aci.md): the
 * model-facing codec must never reach back into the mechanics it
 * serves. Imports point downward only:
 *
 *   substrate  block, bytes, fault, tape, ports, budgets — primitives,
 *              contracts, the machine's numbers.
 *   semantics  image — the pure interpretation readers every projection
 *              shares (fold, resolve, input, closes, unseen).
 *   aci        core/aci/* — the codec between tape-state and model
 *              dialogue: window and focus (what a step sees), readers
 *              (what a model's words mean), protocol (what the machine
 *              says), vocabulary (the systool manual).
 *   mechanics  machine, systools, spawn, runs, delivery, genesis — the
 *              reactive law and the organs; may import anything in core.
 */

const ROOT = resolve(import.meta.dirname, '..')
const SKIP = new Set(['node_modules', '.git', '.berry', '.claude', 'seed', 'infra', 'docs'])

type Edge = { spec: string; typeOnly: boolean; line: number }

const files: string[] = []
const walk = (dir: string): void => {
  for (const e of readdirSync(dir)) {
    if (SKIP.has(e)) continue
    const p = join(dir, e)
    const st = statSync(p)
    if (st.isDirectory()) walk(p)
    else if (/\.(ts|tsx|mjs)$/.test(e) && !e.endsWith('.d.ts')) files.push(p)
  }
}
walk(ROOT)

// Every import/re-export edge. `import type {…}` is a type-only edge —
// erased at compile time, no runtime arrow; a mixed `import { type A, b }`
// counts as value, conservatively.
const IMPORT = /(?:import|export)\s+(type\s+)?[^'"]*?from\s+['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"]/g

const short = (f: string): string => relative(ROOT, f)
const layerOf = (f: string): string => {
  const r = short(f)
  if (r.startsWith('core/')) return 'core'
  if (r.startsWith('adapters/')) return 'adapters'
  if (r.startsWith('app/')) return 'app'
  if (r.startsWith('tests/')) return 'tests'
  return 'shell' // root files, scripts/, eval/, indexer/
}

const resolveSpec = (from: string, spec: string): string | null => {
  if (!spec.startsWith('.')) return null // external: node: or a package
  const base = resolve(dirname(from), spec)
  for (const c of [base, base + '.ts', base + '.tsx', base + '.mjs', join(base, 'index.ts')])
    if (existsSync(c) && statSync(c).isFile()) return c
  return null
}

/** The core tiers, innermost first — an edge may point same-tier or down. */
const TIERS = ['substrate', 'semantics', 'aci', 'mechanics']
const SUBSTRATE = new Set(['block', 'bytes', 'fault', 'tape', 'ports', 'budgets'])
const tierOf = (f: string): number => {
  const r = short(f)
  if (r.startsWith('core/aci/')) return 2
  const name = r.slice('core/'.length).replace(/\.ts$/, '')
  return SUBSTRATE.has(name) ? 0 : name === 'image' ? 1 : 3
}

/** Internal edges a layer may draw. `type:` names layers reachable type-only. */
const WALL: Record<string, { value: Set<string>; type?: Set<string> }> = {
  core: { value: new Set(['core']) },
  adapters: { value: new Set(['adapters', 'core']), type: new Set(['shell']) },
  app: { value: new Set(['app', 'core']) },
  shell: { value: new Set(['shell', 'core', 'adapters']) },
  tests: { value: new Set(['tests', 'core', 'adapters', 'shell']) },
}
/** External imports a layer may draw. */
const OUTSIDE: Record<string, { node: boolean; packages: boolean }> = {
  core: { node: false, packages: false },
  adapters: { node: true, packages: true },
  app: { node: false, packages: true },
  shell: { node: true, packages: true },
  tests: { node: true, packages: true },
}

const graph = new Map<string, Map<string, boolean>>() // file -> target -> typeOnly
const breaches: string[] = []
let edges = 0

for (const f of files) {
  const src = readFileSync(f, 'utf8')
  const layer = layerOf(f)
  const targets = new Map<string, boolean>()
  for (const m of src.matchAll(IMPORT)) {
    const spec = m[2] ?? m[3]
    if (!spec) continue
    const typeOnly = !!m[1]
    const at = `${short(f)}:${src.slice(0, m.index).split('\n').length}`
    edges++
    const target = resolveSpec(f, spec)
    if (!target) {
      const out = OUTSIDE[layer]!
      if (spec.startsWith('node:') && !out.node)
        breaches.push(`${at}: ${layer} imports a platform API ("${spec}") — effects live behind ports`)
      else if (!spec.startsWith('node:') && !out.packages)
        breaches.push(`${at}: ${layer} imports a package ("${spec}") — the layer is self-contained`)
      continue
    }
    if (target === f) continue
    const prev = targets.get(target)
    targets.set(target, prev === undefined ? typeOnly : prev && typeOnly)
    const to = layerOf(target)
    const rule = WALL[layer]!
    if (!rule.value.has(to) && !(typeOnly && rule.type?.has(to)))
      breaches.push(
        `${at}: ${layer} -> ${to} ("${short(target)}")${typeOnly ? ' [type-only]' : ''} — the wall allows ${[...rule.value].join(', ')}${rule.type ? ` (+ ${[...rule.type].join(', ')} type-only)` : ''}`,
      )
    // The ACI wall inside core: an upward edge is the codec reaching into
    // the mechanics it serves — a knowledge loop by direction, type-only
    // or not (core forbids type cycles already; this forbids the arrow).
    if (layer === 'core' && to === 'core' && tierOf(f) < tierOf(target))
      breaches.push(
        `${at}: core tier "${TIERS[tierOf(f)]}" imports upward from "${TIERS[tierOf(target)]}" ("${short(target)}") — inside core the wall points downward: substrate < semantics < aci < mechanics`,
      )
  }
  graph.set(f, targets)
}

// Cycle hunt: DFS, each elementary cycle reported once. STRICT holds
// inside the freeze perimeter — there a type-only loop is still a loop.
const STRICT = new Set(['core', 'adapters'])
const seen = new Set<string>()
const stack: string[] = []
const onPath = new Set<string>()
const dfs = (node: string): void => {
  if (onPath.has(node)) {
    const cycle = stack.slice(stack.indexOf(node))
    const inPerimeter = cycle.every((n) => STRICT.has(layerOf(n)))
    const allValue = cycle.every((n, i) => !graph.get(n)?.get(cycle[(i + 1) % cycle.length]!))
    if (inPerimeter || allValue)
      breaches.push(
        `cycle: ${cycle.map(short).join(' -> ')} -> ${short(cycle[0]!)}` +
          (allValue ? ' (runtime)' : ' (type-only, inside the freeze perimeter)'),
      )
    return
  }
  if (seen.has(node)) return
  onPath.add(node)
  stack.push(node)
  for (const t of graph.get(node)?.keys() ?? []) dfs(t)
  stack.pop()
  onPath.delete(node)
  seen.add(node)
}
for (const f of graph.keys()) dfs(f)

if (breaches.length) {
  for (const b of breaches) console.error(`arch: ${b}`)
  console.error(`arch: ${breaches.length} breach(es)`)
  process.exit(1)
}
console.log(`arch: ok (${files.length} files, ${edges} edges, walls hold, no cycles)`)

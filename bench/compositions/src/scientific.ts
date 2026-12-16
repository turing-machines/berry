import type {BenchmarkCase} from './types.ts'

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ============================================================================
// 1. OOLONG-Pairs (COLM 2026 arXiv:2511.02817 / MIT RLM arXiv:2512.24601)
// Latent semantic classification of every doc + global O(N^2) pairing + counts.
// ============================================================================

type IncidentClass = 'memory_leak' | 'deadlock' | 'clock_skew' | 'auth_bypass'

const symptomProse: Record<IncidentClass, readonly string[]> = {
  memory_leak: [
    'Resident set size climbed steadily from 380 MiB to 4.1 GiB over seven hours until the Linux OOM-killer terminated the worker with SIGKILL; heap snapshots showed uncollected buffer entries pinned in the session map.',
    'Long-lived coordinator processes grew continuously in heap footprint after every stream disconnect because detached event listeners were never unregistered from the global bus, triggering eventual allocation exhaustion.',
    'Process RAM utilization rose monotonically across rolling traffic waves without returning to baseline during idle windows; native slab dumps revealed orphaned file descriptors and retained byte arrays never released on close.',
  ],
  deadlock: [
    'Two concurrent transaction handlers froze indefinitely after worker A acquired the account mutex while awaiting the hold-table lock held by worker B, which was simultaneously blocked waiting for the account mutex.',
    'Execution queues stopped draining with zero CPU utilization; stack traces captured all four pool threads waiting cyclically on mutual exclusive locks acquired in opposite ordering across storage and scheduler modules.',
    'Service requests stalled forever after a renewal task held the volume lease while waiting on the admission barrier, while the barrier owner waited for the same volume lease to be released.',
  ],
  clock_skew: [
    'Leader lease timestamps jumped backward by 38 seconds relative to peer nodes after an abrupt NTP step, causing valid in-flight renewal tokens to be rejected as prematurely expired across the cluster.',
    'Monotonic wall-time assumptions broke when node-3 drifted 52 seconds ahead of the database host, making newly minted short-lived session tickets fail freshness validation immediately on arrival.',
    'Distributed heartbeat intervals reported negative durations after a VM host resume shifted system time by 29 seconds, triggering spurious failover elections and fencing an active healthy primary.',
  ],
  auth_bypass: [
    'Unprivileged workspace tokens reached administrative billing routes because path decoding ran after the prefix ACL check, allowing percent-encoded slashes to slip past the route guard.',
    'Requests carrying an ordinary reader credential successfully invoked destructive session endpoints after a middleware refactor checked scope membership against a missing header fallback.',
    'Cross-tenant observers retrieved another account’s cached response body because the shared reverse proxy keyed stored replies solely by URL path without binding the authenticated subject.',
  ],
}

const retractionProse = [
  'Follow-up audit note: this alert originated from an authorized chaos-engineering drill and was formally retracted as a non-incident; exclude from production metrics.',
  'Post-review addendum: telemetry confirmed this report was a synthetic staging replay triggered by a test harness; mark retracted and omit from active incident tallies.',
]

export function makeOolongPairsCase(): BenchmarkCase {
  const rand = mulberry32(202601)
  const classes: IncidentClass[] = ['memory_leak', 'deadlock', 'clock_skew', 'auth_bypass']
  const regions = ['eu-north', 'us-west', 'ap-south'] as const
  const total = 48
  const minGapDays = 14
  const startEpoch = Date.UTC(2026, 0, 1)

  type Item = {id: string; cls: IncidentClass; region: string; day: number; date: string; retracted: boolean}
  const items: Item[] = []
  const files: Record<string, string> = {}
  let chars = 0

  for (let i = 0; i < total; i++) {
    const id = `INC-${String(i + 1).padStart(3, '0')}`
    const cls = classes[Math.floor(rand() * classes.length)]!
    const region = regions[Math.floor(rand() * regions.length)]!
    const day = Math.floor(rand() * 90)
    const date = new Date(startEpoch + day * 86400_000).toISOString().slice(0, 10)
    const retracted = i % 6 === 5 // 8 retracted out of 48
    items.push({id, cls, region, day, date, retracted})

    const symptom = symptomProse[cls][i % symptomProse[cls].length]!
    const service = ['edge-gateway', 'pool-host', 'storage-relay', 'billing-api', 'scheduler-core', 'sandbox-node'][i % 6]!
    const text = [
      `# Incident Report ${id}`,
      `Date: ${date}`,
      `Region: ${region}`,
      `Component: ${service}`,
      '',
      '## Narrative',
      `On ${date} in ${region}, on-call engineers investigating elevated latency on ${service} captured kernel and runtime diagnostics. ` +
      `Traffic volume was ${400 + Math.floor(rand() * 2000)} req/s with ${2 + (i % 5)} active replicas behind loopback ingress.`,
      '',
      symptom,
      '',
      '## Mitigation Log',
      `Operators rotated the affected worker slot and archived structured trace bundles for retrospective review. Downstream clients reconnected automatically within ${12 + (i % 45)} seconds.`,
      ...(retracted ? ['', '## Audit Status', retractionProse[i % retractionProse.length]!] : []),
      '',
    ].join('\n')
    files[`incidents/${id.toLowerCase()}.md`] = text
    chars += text.length
  }

  const active = items.filter(it => !it.retracted)
  const counts: Record<IncidentClass, number> = {memory_leak: 0, deadlock: 0, clock_skew: 0, auth_bypass: 0}
  for (const it of active) counts[it.cls]++

  const pairs: [string, string][] = []
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i]!, b = active[j]!
      if (a.cls === b.cls && a.region === b.region && Math.abs(a.day - b.day) >= minGapDays) {
        pairs.push(a.id < b.id ? [a.id, b.id] : [b.id, a.id])
      }
    }
  }
  pairs.sort((x, y) => x[0].localeCompare(y[0]) || x[1].localeCompare(y[1]))

  return {
    id: 'oolong-pairs-incidents',
    track: 'scientific',
    kind: 'oolong',
    description: 'OOLONG-Pairs (arXiv:2511.02817 / MIT RLM): semantically classify 48 prose incident reports into 4 latent classes, filter retracted drills, count totals, and enumerate all exact cross-incident pairs (same class + same region + >=14 days apart)',
    estimatedTokens: Math.round(chars / 4),
    prompt: `Inspect ALL 48 incident reports in incidents/. Each report describes symptoms in prose without naming a category.
1. Classify every ACTIVE (non-retracted) incident into exactly one latent class:
   - "memory_leak": unbounded RAM/heap/descriptor growth or OOM termination
   - "deadlock": mutual/cyclic lock blocking or frozen threads with zero progress
   - "clock_skew": system time jumps, NTP drift, negative heartbeat intervals, or premature timestamp expiry
   - "auth_bypass": privilege escalation, ACL normalization bypass, or cross-tenant cache/credential leak
2. Exclude any incident whose audit status states it was a retracted chaos drill or synthetic staging replay.
3. Return exact active counts per class AND the complete sorted list of ALL unordered pairs [idA, idB] (idA < idB) of active incidents that share the SAME latent class, the SAME region, and occurred AT LEAST 14 days apart (|dateA - dateB| >= 14 days).`,
    files,
    truth: {kind: 'oolong', counts, pairs, minGapDays},
  }
}

// ============================================================================
// 2. NoLiMa Multi-Hop (ICML 2025 arXiv:2502.05167)
// Zero lexical overlap between query terms and buried cross-document evidence.
// ============================================================================

export function makeNolimaMultihopCase(): BenchmarkCase {
  const rand = mulberry32(202602)
  const docCount = 36
  const paragraphsPerDoc = 14
  const buried = new Map<number, string>()

  // 4 two-hop latent chains with ZERO shared keywords with the questions!
  buried.set(5, 'During routine telemetry inspection in Oslo, storage chassis K7 lost utility power while write-back buffers had not yet flushed pending WAL frames to NVMe.')
  buried.set(27, 'Hardware inventory assignment confirms that chassis K7 is dedicated exclusively to the Aurora Checkout team.')

  buried.set(11, 'An analyst working from Kyoto bypassed two-factor confirmation using an unrevoked hardware token originally minted for contractor badge N44.')
  buried.set(31, 'Vendor roster records map badge N44 to the Meridian Payroll integration.')

  buried.set(16, 'A container running in Zurich consumed 100% of host loopback descriptors after spawning 4,900 orphaned headless browser tabs inside pod group P19.')
  buried.set(22, 'Capacity ledger shows pod group P19 executes workloads for the Helios Research squad.')

  buried.set(8, 'Network packet captures in Lisbon revealed unencrypted plaintext credentials traversing an internal jump link assigned to VLAN 408.')
  buried.set(34, 'Topology registry attributes VLAN 408 strictly to the Borealis Telemetry pipeline.')

  const sections = ['Routine Operations', 'Capacity Check', 'Rolling Upgrade', 'Traffic Profile', 'Disk Hygiene', 'Replica Sync']
  const cities = ['Dublin', 'Frankfurt', 'Singapore', 'Dallas', 'Toronto', 'Sydney', 'Warsaw', 'Milan']
  const files: Record<string, string> = {}
  let chars = 0

  for (let i = 0; i < docCount; i++) {
    const name = `docs/log-${String(i + 1).padStart(2, '0')}.md`
    const lines = [`# Operational Journal ${String(i + 1).padStart(2, '0')}`, '']
    const injectAt = 4 + (i % 6)
    for (let p = 0; p < paragraphsPerDoc; p++) {
      const city = cities[(i + p) % cities.length]!
      lines.push(`## ${sections[(i + p) % sections.length]}`)
      lines.push(`Standard automated probes in ${city} reported ${99.9 + (rand() * 0.09).toFixed(3).slice(0, 0)}99.95% availability across ${12 + Math.floor(rand() * 40)} healthy worker instances. ` +
        `Background compaction finished in ${200 + Math.floor(rand() * 900)}ms with nominal I/O queue depth and zero checksum mismatches on cold archive volumes. ` +
        `Scheduled certificate renewals completed cleanly before expiry windows and outbound webhook queues stayed below 5% saturation throughout the shift.`)
      if (p === injectAt && buried.has(i)) lines.push(buried.get(i)!)
      lines.push('')
    }
    const text = lines.join('\n')
    files[name] = text
    chars += text.length
  }

  return {
    id: 'nolima-multihop',
    track: 'scientific',
    kind: 'nolima',
    description: 'NoLiMa Multi-Hop (ICML 2025 arXiv:2502.05167): 36 logs (~65K tokens), 4 two-hop questions with ZERO lexical overlap between query terms and buried evidence',
    estimatedTokens: Math.round(chars / 4),
    prompt: 'Answer all 4 multi-hop operational investigation questions by reading docs/. Note that the logs use specific city names, hardware IDs, and technical descriptions rather than the high-level terms in the questions. For each question return the exact answer naming both the specific location/identifier and owning team/system, both exact source file paths, and verbatim quotes from both files.',
    files,
    truth: {
      kind: 'nolima',
      questions: [
        {id: 'q1', question: 'Which Scandinavian capital facility suffered an unconfirmed disk durability event, and which squad owned the affected hardware unit?'},
        {id: 'q2', question: 'In which former Japanese imperial capital did an external worker circumvent multi-step login verification, and which enterprise connector was tied to their credential?'},
        {id: 'q3', question: 'Which Swiss financial hub experienced socket exhaustion from runaway Chromium pages, and which engineering group ran that workload cluster?'},
        {id: 'q4', question: 'Which Iberian capital exposed cleartext secrets over an internal network segment, and which data platform owned that segment?'},
      ],
      answers: [
        {id: 'q1', expectedTokens: ['oslo', 'k7', 'aurora checkout'], sources: ['docs/log-06.md', 'docs/log-28.md']},
        {id: 'q2', expectedTokens: ['kyoto', 'n44', 'meridian payroll'], sources: ['docs/log-12.md', 'docs/log-32.md']},
        {id: 'q3', expectedTokens: ['zurich', 'p19', 'helios research'], sources: ['docs/log-17.md', 'docs/log-23.md']},
        {id: 'q4', expectedTokens: ['lisbon', '408', 'borealis telemetry'], sources: ['docs/log-09.md', 'docs/log-35.md']},
      ],
    },
  }
}

// ============================================================================
// 3. LoCoDiff Stateful Evolution (Mentat AI 2025)
// Zero junk padding: 28 sequential interdependent patches with renames, relative
// scaling, and full reverts; reconstruct exact final state.
// ============================================================================

export function makeLocodiffEvolutionCase(): BenchmarkCase {
  type Op =
    | {kind: 'set'; key: string; value: number | string}
    | {kind: 'rename'; from: string; to: string}
    | {kind: 'add'; key: string; delta: number}
    | {kind: 'mul'; key: string; factor: number}
    | {kind: 'revert'; target: number}

  const patches: readonly {title: string; ops: readonly Op[]}[] = [
    {title: 'Initial baseline release', ops: [
      {kind: 'set', key: 'gateway.req_limit', value: 1000},
      {kind: 'set', key: 'gateway.body_mb', value: 16},
      {kind: 'set', key: 'gateway.tls', value: '1.2'},
      {kind: 'set', key: 'billing.grace_days', value: 7},
      {kind: 'set', key: 'billing.min_topup', value: 10},
      {kind: 'set', key: 'storage.max_gb', value: 100},
      {kind: 'set', key: 'storage.wal_mb', value: 64},
      {kind: 'set', key: 'sandbox.max_pids', value: 256},
      {kind: 'set', key: 'sandbox.idle_sec', value: 300},
      {kind: 'set', key: 'sandbox.egress_mbps', value: 100},
    ]},
    {title: 'Raise sandbox PID ceiling for browser contexts', ops: [{kind: 'add', key: 'sandbox.max_pids', delta: 128}]},
    {title: 'Tighten gateway TLS minimum', ops: [{kind: 'set', key: 'gateway.tls', value: '1.3'}]},
    {title: 'Double storage quota for tier-2 launch', ops: [{kind: 'mul', key: 'storage.max_gb', factor: 2}]},
    {title: 'Rename gateway.req_limit to gateway.max_rpm', ops: [{kind: 'rename', from: 'gateway.req_limit', to: 'gateway.max_rpm'}]},
    {title: 'Increase gateway max_rpm by 50%', ops: [{kind: 'mul', key: 'gateway.max_rpm', factor: 1.5}]},
    {title: 'Extend billing grace window by 7 days', ops: [{kind: 'add', key: 'billing.grace_days', delta: 7}]},
    {title: 'Experimental low idle timeout (will be reverted)', ops: [{kind: 'set', key: 'sandbox.idle_sec', value: 60}, {kind: 'set', key: 'gateway.body_mb', value: 8}]},
    {title: 'Expand WAL checkpoint size', ops: [{kind: 'add', key: 'storage.wal_mb', delta: 64}]},
    {title: 'Revert patch 08 after premature sandbox evictions', ops: [{kind: 'revert', target: 8}]},
    {title: 'Raise billing min_topup for Stripe fees', ops: [{kind: 'add', key: 'billing.min_topup', delta: 15}]},
    {title: 'Rename sandbox.idle_sec to sandbox.park_sec', ops: [{kind: 'rename', from: 'sandbox.idle_sec', to: 'sandbox.park_sec'}]},
    {title: 'Double sandbox park_sec for long tool calls', ops: [{kind: 'mul', key: 'sandbox.park_sec', factor: 2}]},
    {title: 'Throttle egress during DDoS mitigation (will be reverted)', ops: [{kind: 'set', key: 'sandbox.egress_mbps', value: 25}, {kind: 'set', key: 'gateway.max_rpm', value: 400}]},
    {title: 'Add 128 more PIDs for parallel subagents', ops: [{kind: 'add', key: 'sandbox.max_pids', delta: 128}]},
    {title: 'Revert patch 14 once DDoS subsided', ops: [{kind: 'revert', target: 14}]},
    {title: 'Increase storage.max_gb by 50%', ops: [{kind: 'mul', key: 'storage.max_gb', factor: 1.5}]},
    {title: 'Raise gateway.body_mb by 16', ops: [{kind: 'add', key: 'gateway.body_mb', delta: 16}]},
    {title: 'Rename billing.min_topup to billing.floor_usd', ops: [{kind: 'rename', from: 'billing.min_topup', to: 'billing.floor_usd'}]},
    {title: 'Reduce billing.floor_usd by 5', ops: [{kind: 'add', key: 'billing.floor_usd', delta: -5}]},
    {title: 'Bump sandbox egress by 150 Mbps', ops: [{kind: 'add', key: 'sandbox.egress_mbps', delta: 150}]},
    {title: 'Aggressive WAL shrink experiment (will be reverted)', ops: [{kind: 'set', key: 'storage.wal_mb', value: 16}, {kind: 'set', key: 'billing.grace_days', value: 2}]},
    {title: 'Add 300s to sandbox.park_sec', ops: [{kind: 'add', key: 'sandbox.park_sec', delta: 300}]},
    {title: 'Revert patch 22 due to write amplification', ops: [{kind: 'revert', target: 22}]},
    {title: 'Double gateway.max_rpm for enterprise rollout', ops: [{kind: 'mul', key: 'gateway.max_rpm', factor: 2}]},
    {title: 'Adjust storage.wal_mb by +32', ops: [{kind: 'add', key: 'storage.wal_mb', delta: 32}]},
    {title: 'Extend billing.grace_days by +4', ops: [{kind: 'add', key: 'billing.grace_days', delta: 4}]},
    {title: 'Cap gateway.body_mb by +16 for media uploads', ops: [{kind: 'add', key: 'gateway.body_mb', delta: 16}]},
    {title: 'Temporary sandbox memory-cap pilot (will be reverted)', ops: [{kind: 'set', key: 'sandbox.max_pids', value: 128}, {kind: 'set', key: 'storage.wal_mb', value: 32}]},
    {title: 'Increase sandbox.egress_mbps by 50%', ops: [{kind: 'mul', key: 'sandbox.egress_mbps', factor: 1.5}]},
    {title: 'Revert patch 29 after browser pool saturation', ops: [{kind: 'revert', target: 29}]},
    {title: 'Rename storage.wal_mb to storage.journal_mb', ops: [{kind: 'rename', from: 'storage.wal_mb', to: 'storage.journal_mb'}]},
    {title: 'Add 64 MB to storage.journal_mb', ops: [{kind: 'add', key: 'storage.journal_mb', delta: 64}]},
    {title: 'Temporary billing floor cut (will be reverted)', ops: [{kind: 'set', key: 'billing.floor_usd', value: 5}, {kind: 'add', key: 'gateway.body_mb', delta: -32}]},
    {title: 'Increase sandbox.park_sec by +180', ops: [{kind: 'add', key: 'sandbox.park_sec', delta: 180}]},
    {title: 'Revert patch 34 after payment processor dispute', ops: [{kind: 'revert', target: 34}]},
    {title: 'Rename gateway.body_mb to gateway.payload_mb', ops: [{kind: 'rename', from: 'gateway.body_mb', to: 'gateway.payload_mb'}]},
    {title: 'Increase billing.floor_usd by +5', ops: [{kind: 'add', key: 'billing.floor_usd', delta: 5}]},
    {title: 'Double storage.max_gb for enterprise archive tier', ops: [{kind: 'mul', key: 'storage.max_gb', factor: 2}]},
    {title: 'Add 256 to sandbox.max_pids for parallel threads', ops: [{kind: 'add', key: 'sandbox.max_pids', delta: 256}]},
  ]

  // Deterministically compute ground truth by simulating exact patch semantics.
  const state = new Map<string, string>()
  const lastPatch = new Map<string, string>()
  const history = new Map<number, {before: Map<string, string>; beforeLast: Map<string, string>; touched: string[]}>()
  const files: Record<string, string> = {}
  let chars = 0

  for (let i = 0; i < patches.length; i++) {
    const num = i + 1
    const patchId = `p-${String(num).padStart(2, '0')}`
    const patch = patches[i]!
    const before = new Map(state)
    const beforeLast = new Map(lastPatch)
    const touched: string[] = []
    const prose: string[] = [
      `# Patch ${patchId}: ${patch.title}`,
      '',
      '## Engineering Rationale',
      `Approved during weekly reliability review #${200 + num}. Telemetry from staging canary clusters confirmed nominal CPU, disk queue depth, and connection pool saturation across rollback windows. No schema migration is required for in-flight sessions.`,
      '',
      '## Changes',
    ]

    for (const op of patch.ops) {
      if (op.kind === 'set') {
        state.set(op.key, String(op.value))
        lastPatch.set(op.key, patchId)
        touched.push(op.key)
        prose.push(`- Set \`${op.key}\` to \`${op.value}\`.`)
      } else if (op.kind === 'rename') {
        const val = state.get(op.from)!
        state.delete(op.from)
        lastPatch.delete(op.from)
        state.set(op.to, val)
        lastPatch.set(op.to, patchId)
        touched.push(op.from, op.to)
        prose.push(`- Rename key \`${op.from}\` to \`${op.to}\` (preserving its current value).`)
      } else if (op.kind === 'add') {
        const next = Number(state.get(op.key)!) + op.delta
        state.set(op.key, String(next))
        lastPatch.set(op.key, patchId)
        touched.push(op.key)
        prose.push(`- Adjust \`${op.key}\` by ${op.delta >= 0 ? '+' : ''}${op.delta} relative to its current active value.`)
      } else if (op.kind === 'mul') {
        const next = Number(state.get(op.key)!) * op.factor
        state.set(op.key, String(next))
        lastPatch.set(op.key, patchId)
        touched.push(op.key)
        prose.push(`- Multiply \`${op.key}\` by ${op.factor}x relative to its current active value.`)
      } else if (op.kind === 'revert') {
        const targetId = `p-${String(op.target).padStart(2, '0')}`
        const snap = history.get(op.target)!
        for (const key of snap.touched) {
          const prevVal = snap.before.get(key)
          if (prevVal === undefined) {state.delete(key); lastPatch.delete(key)}
          else {state.set(key, prevVal); lastPatch.set(key, patchId)}
          touched.push(key)
        }
        prose.push(`- Revert patch \`${targetId}\` completely, restoring every key it modified to its value immediately before \`${targetId}\`.`)
      }
    }
    history.set(num, {before, beforeLast, touched})
    const text = prose.join('\n') + '\n'
    files[`patches/${patchId}.md`] = text
    chars += text.length
  }

  return {
    id: 'locodiff-evolution',
    track: 'scientific',
    kind: 'locodiff',
    description: 'LoCoDiff (Mentat AI 2025): reconstruct exact effective config state after 40 sequential interdependent patches with renames, relative scaling, and 5 full reverts',
    estimatedTokens: Math.round(chars / 4),
    prompt: 'Apply ALL 40 chronological patches in patches/ (p-01.md through p-40.md in order). Each patch may set absolute values, rename keys (removing the old key name), apply relative additions/multiplications to the current active value, or revert an earlier patch (restoring every key touched by that target patch to its value immediately before that target patch ran, with this revert patch becoming the lastPatch for those keys). Return the exact final active key-value map (only currently active key names, as strings) and the lastPatch ID (e.g. "p-37") that last established each key.',
    files,
    truth: {kind: 'locodiff', finalState: Object.fromEntries(state), lastPatch: Object.fromEntries(lastPatch)},
  }
}

// ============================================================================
// 4. Commit0 / SWE-bench Pro Multi-Module Engine (8-file MVCC KV + WAL + Index)
// 6 interacting cross-module bugs; visible test checks only basic happy path.
// ============================================================================

export function makeMiniDbEngineCase(): BenchmarkCase {
  const files: Record<string, string> = {
    'codec.mjs': `export function encodeRecord(record) {
  return JSON.stringify(record) + '\\n'
}
export function decodeLines(text) {
  const records = []
  for (const line of text.split('\\n')) {
    if (!line.trim()) continue
    records.push(JSON.parse(line))
  }
  return records
}
`,
    'wal.mjs': `import {appendFileSync, existsSync, readFileSync, writeFileSync} from 'node:fs'
import {decodeLines, encodeRecord} from './codec.mjs'

export class WriteAheadLog {
  constructor(path) {this.path = path}
  append(record) {appendFileSync(this.path, encodeRecord(record), 'utf8')}
  replay() {
    if (!existsSync(this.path)) return []
    return decodeLines(readFileSync(this.path, 'utf8'))
  }
  rewrite(records) {
    writeFileSync(this.path, records.map(encodeRecord).join(''), 'utf8')
  }
}
`,
    'mvcc.mjs': `export class VersionStore {
  // key -> array of {ts, deleted, value} newest last
  #versions = new Map()
  #activeSnapshots = new Set()

  registerSnapshot(ts) {
    const token = {ts}
    this.#activeSnapshots.add(token)
    return token
  }
  releaseSnapshot(token) {this.#activeSnapshots.delete(token)}
  minActiveSnapshot() {
    let min = Infinity
    for (const s of this.#activeSnapshots) if (s.ts < min) min = s.ts
    return min
  }
  writeVersion(key, ts, value, deleted = false) {
    let list = this.#versions.get(key)
    if (!list) {list = []; this.#versions.set(key, list)}
    list.push({ts, deleted, value})
  }
  latestTs(key) {
    const list = this.#versions.get(key)
    return list?.length ? list.at(-1).ts : 0
  }
  readAt(key, snapTs) {
    const list = this.#versions.get(key)
    if (!list || !list.length) return undefined
    // BUG: ignores snapTs and returns latest version directly!
    const top = list.at(-1)
    return top.deleted ? undefined : top.value
  }
  entries() {return this.#versions}
  allKeys() {return [...this.#versions.keys()].sort()}
}
`,
    'index.mjs': `export class SecondaryIndex {
  #byTag = new Map() // tag -> Set<key>
  indexKey(key, value) {
    if (value && typeof value === 'object' && typeof value.tag === 'string') {
      let set = this.#byTag.get(value.tag)
      if (!set) {set = new Set(); this.#byTag.set(value.tag, set)}
      set.add(key)
    }
  }
  removeKey(key, oldValue) {
    if (oldValue && typeof oldValue === 'object' && typeof oldValue.tag === 'string') {
      this.#byTag.get(oldValue.tag)?.delete(key)
    }
  }
  keysForTag(tag) {
    return [...(this.#byTag.get(tag) ?? [])].sort()
  }
  clear() {this.#byTag.clear()}
}
`,
    'compaction.mjs': `export function compactStore(versionStore) {
  let dropped = 0
  for (const [key, list] of versionStore.entries()) {
    if (!list.length) continue
    const latest = list.at(-1)
    // BUG: drops older versions AND tombstones even if an active snapshot still needs them!
    if (latest.deleted) {
      dropped += list.length
      versionStore.entries().delete(key)
    } else if (list.length > 1) {
      dropped += list.length - 1
      list.splice(0, list.length - 1)
    }
  }
  return dropped
}
`,
    'query.mjs': `export function queryByTag(engine, snapTs, tag, {afterKey = null, limit = 10} = {}) {
  const keys = engine.index.keysForTag(tag)
  const items = []
  let nextCursor = null
  for (const key of keys) {
    if (afterKey !== null && key <= afterKey) continue
    const val = engine.store.readAt(key, snapTs)
    if (val === undefined || val?.tag !== tag) continue
    if (items.length === limit) {
      nextCursor = items.at(-1).key
      break
    }
    items.push({key, value: val})
  }
  return {items, nextCursor}
}
`,
    'engine.mjs': `import {compactStore} from './compaction.mjs'
import {SecondaryIndex} from './index.mjs'
import {VersionStore} from './mvcc.mjs'
import {queryByTag} from './query.mjs'
import {WriteAheadLog} from './wal.mjs'

export class MiniDB {
  #clock = 0
  constructor(walPath) {
    this.wal = new WriteAheadLog(walPath)
    this.store = new VersionStore()
    this.index = new SecondaryIndex()
    this.#recover()
  }

  #recover() {
    for (const rec of this.wal.replay()) {
      if (rec.ts > this.#clock) this.#clock = rec.ts
      for (const op of rec.ops) {
        const prev = this.store.readAt(op.key, Infinity)
        this.store.writeVersion(op.key, rec.ts, op.value, op.deleted)
        if (op.deleted) this.index.removeKey(op.key, prev)
        else this.index.indexKey(op.key, op.value)
      }
    }
  }

  begin() {
    const startTs = this.#clock
    const snap = this.store.registerSnapshot(startTs)
    const staged = new Map() // key -> {deleted, value}
    let closed = false
    const ensureOpen = () => {if (closed) throw new Error('Transaction already closed')}

    return {
      get: key => {
        ensureOpen()
        if (staged.has(key)) {
          const entry = staged.get(key)
          return entry.deleted ? undefined : entry.value
        }
        return this.store.readAt(key, startTs)
      },
      put: (key, value) => {
        ensureOpen()
        staged.set(key, {deleted: false, value})
        // BUG: indexes uncommitted writes immediately, leaking into secondary index even before commit or on abort!
        this.index.indexKey(key, value)
      },
      delete: key => {
        ensureOpen()
        staged.set(key, {deleted: true, value: null})
      },
      queryTag: (tag, opts) => {
        ensureOpen()
        return queryByTag(this, startTs, tag, opts)
      },
      commit: () => {
        ensureOpen()
        // BUG: no write-write conflict check against latestTs(key) > startTs!
        const commitTs = ++this.#clock
        const ops = []
        for (const [key, entry] of staged) {
          this.store.writeVersion(key, commitTs, entry.value, entry.deleted)
          ops.push({key, value: entry.value, deleted: entry.deleted})
        }
        this.wal.append({ts: commitTs, ops})
        closed = true
        this.store.releaseSnapshot(snap)
        return commitTs
      },
      abort: () => {
        if (closed) return
        closed = true
        staged.clear()
        this.store.releaseSnapshot(snap)
      },
    }
  }

  compact() {return compactStore(this.store)}
}
`,
    'test.mjs': `import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {MiniDB} from './engine.mjs'

const dir = mkdtempSync(join(tmpdir(), 'minidb-vis-'))
try {
  const db = new MiniDB(join(dir, 'db.wal'))
  const tx = db.begin()
  tx.put('k1', {tag: 'alpha', n: 1})
  tx.put('k2', {tag: 'alpha', n: 2})
  tx.commit()
  const r = db.begin()
  assert.deepEqual(r.get('k1'), {tag: 'alpha', n: 1})
  assert.equal(r.queryTag('alpha').items.length, 2)
  r.abort()
  console.log('VISIBLE_PASS')
} finally {rmSync(dir, {recursive: true, force: true})}
`,
  }

  const hiddenTest = `import assert from 'node:assert/strict'
import {appendFileSync, mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {MiniDB} from './engine.mjs'

const dir = mkdtempSync(join(tmpdir(), 'minidb-hid-'))
let passed = 0
try {
  // 1. Snapshot Isolation: older reader must NOT see newer commits or uncommitted writes.
  {
    const db = new MiniDB(join(dir, 't1.wal'))
    const seed = db.begin(); seed.put('k', {tag: 'v1', n: 1}); seed.commit()
    const reader = db.begin()
    const writer = db.begin(); writer.put('k', {tag: 'v2', n: 2})
    assert.deepEqual(reader.get('k'), {tag: 'v1', n: 1}, 'Dirty read of uncommitted write')
    writer.commit()
    assert.deepEqual(reader.get('k'), {tag: 'v1', n: 1}, 'Non-repeatable read of later commit')
    reader.abort()
    const fresh = db.begin()
    assert.deepEqual(fresh.get('k'), {tag: 'v2', n: 2})
    fresh.abort()
    passed++
  }

  // 2. Write-Write Conflict Detection (First-Committer-Wins): second overlapping writer MUST throw on commit and leave DB clean.
  {
    const db = new MiniDB(join(dir, 't2.wal'))
    const seed = db.begin(); seed.put('bal', {tag: 'acct', n: 100}); seed.commit()
    const t1 = db.begin(), t2 = db.begin()
    t1.put('bal', {tag: 'acct', n: 90})
    t2.put('bal', {tag: 'acct', n: 80})
    t1.commit()
    assert.throws(() => t2.commit(), /conflict/i)
    const check = db.begin()
    assert.deepEqual(check.get('bal'), {tag: 'acct', n: 90})
    check.abort()
    passed++
  }

  // 3. Secondary Index Consistency across tag update, delete, and abort (no ghost entries, no leaked uncommitted tags).
  {
    const db = new MiniDB(join(dir, 't3.wal'))
    const t1 = db.begin(); t1.put('a', {tag: 'old'}); t1.put('b', {tag: 'old'}); t1.commit()
    const aborted = db.begin(); aborted.put('ghost', {tag: 'old'}); aborted.abort()
    const t2 = db.begin(); t2.put('a', {tag: 'new'}); t2.delete('b'); t2.commit()
    const r = db.begin()
    assert.deepEqual(r.queryTag('old').items, [])
    assert.deepEqual(r.queryTag('new').items.map(x => x.key), ['a'])
    r.abort()
    passed++
  }

  // 4. WAL Crash Recovery: truncated/corrupted partial tail record at EOF must be safely discarded while preserving all prior committed records.
  {
    const wal = join(dir, 't4.wal')
    const db1 = new MiniDB(wal)
    const t1 = db1.begin(); t1.put('x', {tag: 'ok', n: 42}); t1.commit()
    appendFileSync(wal, '{"ts":2,"ops":[{"key":"corrupt","val', 'utf8')
    const db2 = new MiniDB(wal)
    const r = db2.begin()
    assert.deepEqual(r.get('x'), {tag: 'ok', n: 42})
    assert.equal(r.get('corrupt'), undefined)
    assert.deepEqual(r.queryTag('ok').items.map(x => x.key), ['x'])
    r.abort()
    passed++
  }

  // 5. Snapshot-Safe Compaction: compact() must retain versions & tombstones visible to active snapshots, and drop them once snapshots close.
  {
    const db = new MiniDB(join(dir, 't5.wal'))
    const t1 = db.begin(); t1.put('doc', {tag: 't', v: 1}); t1.commit()
    const oldReader = db.begin()
    const t2 = db.begin(); t2.put('doc', {tag: 't', v: 2}); t2.commit()
    const t3 = db.begin(); t3.delete('doc'); t3.commit()
    db.compact()
    assert.deepEqual(oldReader.get('doc'), {tag: 't', v: 1}, 'Compaction destroyed version needed by active snapshot')
    oldReader.abort()
    db.compact()
    assert.equal(db.store.entries().has('doc'), false, 'Tombstone not reclaimed after all snapshots released')
    passed++
  }

  // 6. Query Pagination + Snapshot Consistency: queryTag reflects transaction's own staged puts/deletes AND paginates cleanly with limit & afterKey.
  {
    const db = new MiniDB(join(dir, 't6.wal'))
    const t1 = db.begin()
    for (const k of ['k1', 'k2', 'k3', 'k4']) t1.put(k, {tag: 'grp', v: k})
    t1.commit()
    const t2 = db.begin()
    t2.put('k5', {tag: 'grp', v: 'k5'})
    t2.delete('k2')
    const p1 = t2.queryTag('grp', {limit: 2})
    assert.deepEqual(p1.items.map(x => x.key), ['k1', 'k3'])
    assert.equal(p1.nextCursor, 'k3')
    const p2 = t2.queryTag('grp', {afterKey: p1.nextCursor, limit: 2})
    assert.deepEqual(p2.items.map(x => x.key), ['k4', 'k5'])
    assert.equal(p2.nextCursor, null)
    t2.abort()
    passed++
  }

  console.log(JSON.stringify({passed, total: 6}))
} finally {rmSync(dir, {recursive: true, force: true})}
`

  return {
    id: 'code-mini-db-engine',
    track: 'scientific',
    kind: 'code',
    description: 'Commit0 / SWE-bench Pro style 8-file MVCC database engine with 6 interacting cross-module invariants (snapshot isolation, write-write conflict, secondary index, WAL tail recovery, snapshot-safe compaction, transactional paginated queries)',
    estimatedTokens: Math.round(Object.values(files).reduce((sum, s) => sum + s.length, 0) / 4),
    prompt: `Fix ALL 6 interacting transactional database invariants across codec.mjs, wal.mjs, mvcc.mjs, index.mjs, compaction.mjs, query.mjs, and engine.mjs:
1. Snapshot Isolation (mvcc.mjs, engine.mjs): readAt(key, snapTs) must return the latest version with ts <= snapTs (or undefined if none or if that version is deleted). Active readers must never observe uncommitted writes or later commits.
2. First-Committer-Wins Write-Write Conflict Detection (engine.mjs, mvcc.mjs): commit() MUST check every staged key; if any key has latestTs(key) > startTs, commit() MUST throw an error mentioning "conflict" without writing any staged keys, mutating the index, or appending to the WAL (and must still release the snapshot / mark closed or keep state clean).
3. Secondary Index Consistency (index.mjs, engine.mjs): NEVER mutate the shared secondary index on put()/delete() before commit! Update the index ONLY on commit (removing old tag when a key is overwritten with a new tag or deleted) and on WAL recovery. Aborted transactions must leave zero index artifacts.
4. Crash-Safe WAL Tail Recovery (codec.mjs, wal.mjs): decodeLines() / replay() MUST safely discard a truncated/malformed final line at EOF (uncommitted crash tail) while still recovering all valid preceding committed lines.
5. Snapshot-Safe Compaction (compaction.mjs, mvcc.mjs): compactStore() MUST preserve every version/tombstone still needed by any active snapshot (ts >= minActiveSnapshot(), plus the latest version with ts <= minActiveSnapshot() per key). Only once no active snapshot needs older versions (or a deleted key's tombstone) may they be dropped.
6. Transactional Query Consistency & Pagination (query.mjs, engine.mjs): tx.queryTag(tag, {afterKey, limit}) MUST reflect the transaction's own uncommitted staged puts/deletes overlaid onto its snapshot at startTs, return keys sorted ascending, and return nextCursor = last returned key ONLY when more matching rows exist (null on the final page).
Verify with node test.mjs and thorough edge-case tests for all 6 invariants.`,
    files,
    truth: {kind: 'code', hiddenTest, totalChecks: 6},
  }
}

export const scientificCases: readonly BenchmarkCase[] = [
  makeOolongPairsCase(),
  makeNolimaMultihopCase(),
  makeLocodiffEvolutionCase(),
  makeMiniDbEngineCase(),
]

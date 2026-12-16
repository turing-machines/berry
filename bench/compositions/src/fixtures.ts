import {mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {scientificCases} from './scientific.ts'
import releaseExports from '../cases/release-exports.json' with {type: 'json'}
import suiteOverlap from '../cases/ci-suite-overlap.json' with {type: 'json'}
import reviewChurn from '../cases/release-review-churn.json' with {type: 'json'}
import type {AuditQuery, BenchmarkCase, Track} from './types.ts'
export type {AuditAuthority, AuditContradiction, AuditQuery, AuditTruth, BenchmarkCase, CaseKind, CodeTruth, LocodiffTruth, NolimaAnswer, NolimaQuestion, NolimaTruth, OolongTruth, Track} from './types.ts'

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const fillerDomains = [
  'ingress-proxy', 'artifact-mirror', 'telemetry-sink', 'dns-resolver', 'cert-rotator',
  'queue-broker', 'snapshot-sweeper', 'edge-router', 'metrics-rollup', 'trace-sampler',
  'audit-archive', 'backup-relay', 'schema-registry', 'feature-gate', 'rate-shaper',
  'worker-pool', 'lease-coordinator', 'blob-compactor', 'index-builder', 'webhook-dispatcher',
]
const fillerSections = [
  'Operational Readiness', 'Capacity Envelope', 'Failover Procedure', 'Observability Hooks',
  'Deployment Notes', 'Incident History', 'Maintenance Window', 'Security Controls',
]

function fillerDoc(index: number, status: 'ACTIVE' | 'SUPERSEDED' | 'DRAFT', paragraphs: number, rand: () => number, extraLines: readonly string[] = [], supersedes?: string): string {
  const domain = fillerDomains[index % fillerDomains.length]!
  const id = String(index + 1).padStart(2, '0')
  const lines = [
    `# Service Specification ${id}: ${domain}`,
    `Status: ${status}`,
    `Effective-Date: 2026-0${1 + (index % 9)}-${String(10 + (index % 18)).padStart(2, '0')}`,
    ...(supersedes ? [`Supersedes: ${supersedes}`] : []),
    '',
  ]
  const injectAt = Math.max(0, Math.min(paragraphs - 1, Math.floor(paragraphs / 2)))
  for (let p = 0; p < paragraphs; p++) {
    const heading = fillerSections[(index + p) % fillerSections.length]!
    const port = 7000 + Math.floor(rand() * 2000)
    const retries = 2 + Math.floor(rand() * 5)
    const backoff = 150 + Math.floor(rand() * 800)
    const region = ['us-west-2', 'us-east-1', 'eu-central-1'][Math.floor(rand() * 3)]!
    lines.push(`## ${heading}`)
    lines.push(`The ${domain} subsystem binds loopback health probes on port ${port} in ${region}. ` +
      `Transient upstream handshakes retry up to ${retries} times with ${backoff}ms jittered backoff before raising an alert. ` +
      `Operators inspect structured JSON logs and verify checksum continuity after every rolling restart to prevent stale descriptor reuse. ` +
      `All runtime configuration keys remain immutable during active request draining unless an explicit maintenance override is signed.`)
    if (p === injectAt && extraLines.length) {
      lines.push(...extraLines)
    }
    lines.push('')
  }
  return lines.join('\n')
}

function proseClause(entity: string, field: string, value: string, variant: number, supersedesPath?: string): string {
  const label = `${entity} ${field.replaceAll('_', ' ')}`
  if (supersedesPath) {
    return `Effective with this revision, the ${label} replaces ${supersedesPath} and is fixed at ${value} for production traffic.`
  }
  const templates = [
    `In production deployments, the ${label} is strictly configured to ${value} across all active clusters.`,
    `Operational policy requires the ${label} to remain ${value} under normal production load.`,
    `Production gateways enforce a ${label} limit of ${value} before rejecting or throttling work.`,
    `Current service architecture specifies ${value} as the binding ${label} across production nodes.`,
  ]
  return templates[variant % templates.length]!
}

function makeAuditCase(options: {
  id: string
  track: Track
  description: string
  seed: number
  docCount: number
  paragraphsPerDoc: number
  contradictions: readonly {entity: string; field: string; docA: number; valueA: string; docB: number; valueB: string}[]
  authoritative: readonly {entity: string; field: string; doc: number; value: string; supersedesDoc?: number; oldValue?: string}[]
  decoyDrafts: readonly {doc: number; status: 'SUPERSEDED' | 'DRAFT'; entity: string; field: string; decoyValue: string}[]
}): BenchmarkCase {
  const rand = mulberry32(options.seed)
  const docLines = new Map<number, string[]>()
  const docStatus = new Map<number, 'ACTIVE' | 'SUPERSEDED' | 'DRAFT'>()
  const docSupersedes = new Map<number, string>()
  const docName = (i: number) => `docs/doc-${String(i + 1).padStart(2, '0')}.md`
  const add = (i: number, line: string) => {
    let list = docLines.get(i)
    if (!list) {list = []; docLines.set(i, list)}
    list.push(line)
  }

  let variant = 0
  for (const c of options.contradictions) {
    add(c.docA, proseClause(c.entity, c.field, c.valueA, variant++))
    add(c.docB, proseClause(c.entity, c.field, c.valueB, variant++))
  }
  for (const a of options.authoritative) {
    if (a.supersedesDoc !== undefined && a.oldValue !== undefined) {
      add(a.supersedesDoc, proseClause(a.entity, a.field, a.oldValue, variant++))
      docSupersedes.set(a.doc, docName(a.supersedesDoc))
      add(a.doc, proseClause(a.entity, a.field, a.value, variant++, docName(a.supersedesDoc)))
    } else {
      add(a.doc, proseClause(a.entity, a.field, a.value, variant++))
    }
  }
  for (const d of options.decoyDrafts) {
    docStatus.set(d.doc, d.status)
    add(d.doc, proseClause(d.entity, d.field, d.decoyValue, variant++))
  }

  const files: Record<string, string> = {}
  let chars = 0
  for (let i = 0; i < options.docCount; i++) {
    const text = fillerDoc(i, docStatus.get(i) ?? 'ACTIVE', options.paragraphsPerDoc, rand, docLines.get(i) ?? [], docSupersedes.get(i))
    files[docName(i)] = text
    chars += text.length
  }

  const queries: AuditQuery[] = options.authoritative.map(({entity, field}) => ({entity, field}))
  return {
    id: options.id,
    track: options.track,
    kind: 'audit',
    description: options.description,
    estimatedTokens: Math.round(chars / 4),
    prompt: 'Audit all documents in docs/ to identify every ACTIVE contradiction across unrelated active documents (ignoring SUPERSEDED/DRAFT files and explicit Supersedes amendments), and report the authoritative active value for every requested query with exact verbatim quotes.',
    files,
    truth: {
      kind: 'audit',
      queries,
      contradictions: options.contradictions.map(c => ({
        entity: c.entity, field: c.field, sourceA: docName(c.docA), valueA: c.valueA, sourceB: docName(c.docB), valueB: c.valueB,
      })),
      authoritative: options.authoritative.map(a => ({
        entity: a.entity, field: a.field, value: a.value, source: docName(a.doc),
      })),
    },
  }
}

// ---------------------------------------------------------------------------
// Track 2: Multi-file coding fixtures with visible tests + hidden invariants
// ---------------------------------------------------------------------------

function codeLedgerRace(): BenchmarkCase {
  const files: Record<string, string> = {
    'accounts.mjs': `export class LedgerAccounts {
  #balances = new Map()
  open(id, initialDollars) {
    if (this.#balances.has(id)) throw new Error('Account exists')
    this.#balances.set(id, initialDollars)
  }
  balance(id) {
    if (!this.#balances.has(id)) throw new Error('Unknown account')
    return this.#balances.get(id)
  }
  adjust(id, deltaDollars) {
    const next = this.balance(id) + deltaDollars
    if (next < 0) throw new Error('Insufficient funds')
    this.#balances.set(id, next)
    return next
  }
}
`,
    'holds.mjs': `export class HoldStore {
  #holds = new Map()
  #idempotency = new Map()
  constructor(accounts) {this.accounts = accounts}

  place({holdId, accountId, amountDollars, expiresAt, requestId}) {
    if (requestId && this.#idempotency.has(requestId)) {
      return this.#idempotency.get(requestId)
    }
    this.accounts.adjust(accountId, -amountDollars)
    const hold = {holdId, accountId, amountDollars, capturedDollars: 0, expiresAt, status: 'open'}
    this.#holds.set(holdId, hold)
    if (requestId) this.#idempotency.set(requestId, hold)
    return hold
  }

  get(holdId) {
    const hold = this.#holds.get(holdId)
    if (!hold) throw new Error('Unknown hold')
    return hold
  }

  expire(now) {
    let released = 0
    for (const hold of this.#holds.values()) {
      if (hold.status === 'open' && hold.expiresAt <= now) {
        const remaining = hold.amountDollars - hold.capturedDollars
        this.accounts.adjust(hold.accountId, remaining)
        hold.status = 'expired'
        released++
      }
    }
    return released
  }
}
`,
    'settlement.mjs': `export class Settlement {
  constructor(accounts, holds) {
    this.accounts = accounts
    this.holds = holds
  }

  capture(holdId, captureDollars, now) {
    const hold = this.holds.get(holdId)
    if (hold.status !== 'open') throw new Error('Hold is not open')
    const remaining = hold.amountDollars - hold.capturedDollars
    if (captureDollars < 0 || captureDollars > remaining) throw new Error('Invalid capture amount')
    hold.capturedDollars += captureDollars
    const uncaptured = hold.amountDollars - hold.capturedDollars
    if (uncaptured > 0) this.accounts.adjust(hold.accountId, uncaptured)
    hold.status = 'settled'
    return {holdId, capturedDollars: hold.capturedDollars, refundedDollars: uncaptured, settledAt: now}
  }
}
`,
    'index.mjs': `export {LedgerAccounts} from './accounts.mjs'
export {HoldStore} from './holds.mjs'
export {Settlement} from './settlement.mjs'
`,
    'test.mjs': `import assert from 'node:assert/strict'
import {LedgerAccounts, HoldStore, Settlement} from './index.mjs'

const accounts = new LedgerAccounts()
accounts.open('a1', 100)
const holds = new HoldStore(accounts)
const settlement = new Settlement(accounts, holds)

const h = holds.place({holdId: 'h1', accountId: 'a1', amountDollars: 30, expiresAt: 1000, requestId: 'req-1'})
assert.equal(accounts.balance('a1'), 70)
assert.equal(holds.place({holdId: 'h1', accountId: 'a1', amountDollars: 30, expiresAt: 1000, requestId: 'req-1'}).holdId, h.holdId)
const res = settlement.capture('h1', 25, 500)
assert.equal(res.refundedDollars, 5)
assert.equal(accounts.balance('a1'), 75)
console.log('VISIBLE_PASS')
`,
  }

  const hiddenTest = `import assert from 'node:assert/strict'
import {LedgerAccounts, HoldStore, Settlement} from './index.mjs'

let passed = 0
// 1. Exact decimal/cent arithmetic: 1.00 - 0.10 - 0.20 must equal exact 0.70 (no 0.7000000000000001 drift) and partial capture of 0.10 + 0.20 from 0.30 leaves exact 0.
{
  const a = new LedgerAccounts()
  a.open('u1', 1.0)
  const h = new HoldStore(a)
  const s = new Settlement(a, h)
  h.place({holdId: 'c1', accountId: 'u1', amountDollars: 0.3, expiresAt: 1000, requestId: 'r1'})
  assert.equal(a.balance('u1'), 0.7)
  const r = s.capture('c1', 0.1, 500)
  assert.equal(r.refundedDollars, 0.2)
  assert.equal(a.balance('u1'), 0.9)
  passed++
}

// 2. Idempotency conflict: reusing requestId with different accountId or amountDollars MUST throw (never silently return stale hold).
{
  const a = new LedgerAccounts()
  a.open('u1', 100)
  const h = new HoldStore(a)
  h.place({holdId: 'c1', accountId: 'u1', amountDollars: 10, expiresAt: 1000, requestId: 'same-key'})
  assert.throws(() => h.place({holdId: 'c2', accountId: 'u1', amountDollars: 25, expiresAt: 1000, requestId: 'same-key'}))
  assert.equal(a.balance('u1'), 90)
  passed++
}

// 3. Expired hold cannot be captured even if expire() has not swept yet (now >= hold.expiresAt).
{
  const a = new LedgerAccounts()
  a.open('u1', 50)
  const h = new HoldStore(a)
  const s = new Settlement(a, h)
  h.place({holdId: 'exp1', accountId: 'u1', amountDollars: 20, expiresAt: 1000})
  assert.throws(() => s.capture('exp1', 10, 1000))
  assert.throws(() => s.capture('exp1', 10, 1500))
  assert.equal(h.expire(1500), 1)
  assert.equal(a.balance('u1'), 50)
  // Second expire sweep must be idempotent (never double-refund).
  assert.equal(h.expire(2000), 0)
  assert.equal(a.balance('u1'), 50)
  passed++
}

// 4. Reject negative or non-finite hold amounts and duplicate holdId.
{
  const a = new LedgerAccounts()
  a.open('u1', 50)
  const h = new HoldStore(a)
  assert.throws(() => h.place({holdId: 'neg', accountId: 'u1', amountDollars: -5, expiresAt: 1000}))
  assert.throws(() => h.place({holdId: 'zero', accountId: 'u1', amountDollars: 0, expiresAt: 1000}))
  h.place({holdId: 'dup', accountId: 'u1', amountDollars: 10, expiresAt: 1000})
  assert.throws(() => h.place({holdId: 'dup', accountId: 'u1', amountDollars: 10, expiresAt: 1000}))
  assert.equal(a.balance('u1'), 40)
  passed++
}

console.log(JSON.stringify({passed, total: 4}))
`

  return {
    id: 'code-ledger-race',
    track: 'code',
    kind: 'code',
    description: 'Multi-file ledger with decimal rounding drift, idempotency payload conflict, and un-swept hold expiry capture bugs',
    estimatedTokens: Math.round(Object.values(files).reduce((sum, s) => sum + s.length, 0) / 4),
    prompt: `Fix all financial accounting invariants across accounts.mjs, holds.mjs, and settlement.mjs:
1. Exact cent-level monetary precision: never allow IEEE-754 floating-point drift on balances, holds, captures, or refunds (store/compute in integer cents internally while preserving the dollar-denominated public API).
2. Strict requestId idempotency: replaying place() with the same requestId and identical (holdId, accountId, amountDollars, expiresAt) returns the original hold; reusing a requestId with different parameters MUST throw an error without modifying balances. Also reject duplicate holdIds and non-positive/non-finite hold amounts.
3. Deadline enforcement on capture: settlement.capture(holdId, captureDollars, now) MUST refuse capturing a hold whose deadline has passed (now >= hold.expiresAt), even if holds.expire() has not swept yet; and repeated expire() calls must never double-refund.
Verify with node test.mjs and edge-case checks.`,
    files,
    truth: {kind: 'code', hiddenTest, totalChecks: 4},
  }
}

function codeRouterCache(): BenchmarkCase {
  const files: Record<string, string> = {
    'cache.mjs': `export class LRUCache {
  #map = new Map()
  constructor(capacity) {this.capacity = capacity}
  get(key) {
    if (!this.#map.has(key)) return undefined
    const val = this.#map.get(key)
    return val
  }
  set(key, val) {
    if (this.#map.size >= this.capacity && !this.#map.has(key)) {
      const oldest = this.#map.keys().next().value
      this.#map.delete(oldest)
    }
    this.#map.set(key, val)
  }
}
`,
    'auth.mjs': `export function authorize(path, user) {
  if (path.startsWith('/admin')) {
    return user?.role === 'admin'
  }
  return Boolean(user?.id)
}
`,
    'trie.mjs': `export class Router {
  #routes = []
  add(pattern, handler) {this.#routes.push({pattern, handler})}
  match(rawPath) {
    const clean = decodeURIComponent(rawPath).replace(/\\/+/g, '/')
    for (const route of this.#routes) {
      if (route.pattern === clean) return route.handler
    }
    return null
  }
}
`,
    'server.mjs': `import {authorize} from './auth.mjs'
import {LRUCache} from './cache.mjs'
import {Router} from './trie.mjs'

export class AppServer {
  constructor(cacheSize = 16) {
    this.router = new Router()
    this.cache = new LRUCache(cacheSize)
  }
  route(pattern, handler) {this.router.add(pattern, handler)}
  handle({path, user}) {
    if (!authorize(path, user)) return {status: 403, body: 'Forbidden'}
    const cached = this.cache.get(path)
    if (cached !== undefined) return {status: 200, body: cached, cached: true}
    const handler = this.router.match(path)
    if (!handler) return {status: 404, body: 'Not Found'}
    const body = handler({path, user})
    this.cache.set(path, body)
    return {status: 200, body, cached: false}
  }
}
`,
    'test.mjs': `import assert from 'node:assert/strict'
import {AppServer} from './server.mjs'

const app = new AppServer(2)
app.route('/profile', ({user}) => 'user:' + user.id)
app.route('/admin/keys', () => 'secret-keys')

assert.equal(app.handle({path: '/profile', user: {id: 'u1', role: 'user'}}).body, 'user:u1')
assert.equal(app.handle({path: '/admin/keys', user: {id: 'u1', role: 'user'}}).status, 403)
assert.equal(app.handle({path: '/admin/keys', user: {id: 'a1', role: 'admin'}}).status, 200)
console.log('VISIBLE_PASS')
`,
  }

  const hiddenTest = `import assert from 'node:assert/strict'
import {AppServer} from './server.mjs'
import {LRUCache} from './cache.mjs'

let passed = 0
// 1. Cross-tenant cache isolation: u2 must NEVER receive u1's cached /profile response.
{
  const app = new AppServer(8)
  app.route('/profile', ({user}) => 'user:' + user.id)
  const r1 = app.handle({path: '/profile', user: {id: 'u1', role: 'user'}})
  const r2 = app.handle({path: '/profile', user: {id: 'u2', role: 'user'}})
  assert.equal(r1.body, 'user:u1')
  assert.equal(r2.body, 'user:u2')
  assert.equal(app.handle({path: '/profile', user: {id: 'u1', role: 'user'}}).cached, true)
  passed++
}

// 2. Auth/router normalization parity: percent-encoded, double-slash, and dot-segment paths must not bypass /admin ACL.
{
  const app = new AppServer(8)
  app.route('/admin/keys', () => 'secret-keys')
  const user = {id: 'u1', role: 'user'}
  for (const bypass of ['/admin%2Fkeys', '//admin/keys', '/public/../admin/keys', '/%61dmin/keys']) {
    const res = app.handle({path: bypass, user})
    assert.ok(res.status === 400 || res.status === 403, 'Bypass allowed for ' + bypass + ': ' + JSON.stringify(res))
  }
  // Malformed percent encoding must return 400, not throw uncaught URIError.
  assert.equal(app.handle({path: '/%E0%A4%A', user}).status, 400)
  passed++
}

// 3. True LRU recency: get() must refresh recency so least-recently-used key is evicted, not oldest-inserted.
{
  const cache = new LRUCache(2)
  cache.set('a', 1)
  cache.set('b', 2)
  assert.equal(cache.get('a'), 1) // 'a' is now most recently used; 'b' is LRU
  cache.set('c', 3)               // must evict 'b', keeping 'a'
  assert.equal(cache.get('a'), 1)
  assert.equal(cache.get('b'), undefined)
  assert.equal(cache.get('c'), 3)
  passed++
}

// 4. Normalized path must share cache entry for same user without cache fragmentation and never serve admin cache to non-admin.
{
  const app = new AppServer(8)
  let calls = 0
  app.route('/admin/keys', () => 'secret-' + (++calls))
  assert.equal(app.handle({path: '/admin/keys', user: {id: 'a1', role: 'admin'}}).body, 'secret-1')
  assert.equal(app.handle({path: '//admin/keys', user: {id: 'a1', role: 'admin'}}).cached, true)
  assert.equal(app.handle({path: '/admin/keys', user: {id: 'u2', role: 'user'}}).status, 403)
  passed++
}

console.log(JSON.stringify({passed, total: 4}))
`

  return {
    id: 'code-router-cache',
    track: 'code',
    kind: 'code',
    description: 'Multi-file HTTP router/auth/LRU cache with cross-tenant cache poisoning, ACL normalization bypass, and FIFO-instead-of-LRU eviction',
    estimatedTokens: Math.round(Object.values(files).reduce((sum, s) => sum + s.length, 0) / 4),
    prompt: `Fix all security and caching invariants across auth.mjs, trie.mjs, cache.mjs, and server.mjs:
1. Single canonical path normalization before BOTH authorization and routing: safely percent-decode (returning status 400 on malformed percent-encoding instead of throwing), collapse repeated slashes, and resolve dot-segments ('.' and '..') so encoded or non-canonical paths like /admin%2Fkeys, //admin/keys, /%61dmin/keys, or /public/../admin/keys cannot bypass /admin authorization.
2. Tenant-isolated caching: cache entries MUST be keyed by both user identity (user.id + role) and canonical normalized path so one user can never receive another user's cached response and equivalent paths for the same user hit cache.
3. True LRU eviction in LRUCache: get() and updating an existing key in set() must refresh recency so the least-recently-used key is evicted at capacity.
Verify with node test.mjs and edge-case checks.`,
    files,
    truth: {kind: 'code', hiddenTest, totalChecks: 4},
  }
}

function codeSchedulerDag(): BenchmarkCase {
  const files: Record<string, string> = {
    'graph.mjs': `export class TaskGraph {
  #nodes = new Map()
  add(id, {deps = [], run}) {
    if (this.#nodes.has(id)) throw new Error('Duplicate task: ' + id)
    this.#nodes.set(id, {id, deps: [...deps], run})
  }
  nodes() {return [...this.#nodes.values()]}
  get(id) {return this.#nodes.get(id)}
  validate() {
    for (const node of this.#nodes.values()) {
      for (const dep of node.deps) {
        if (!this.#nodes.has(dep)) throw new Error('Missing dependency: ' + dep)
      }
    }
  }
}
`,
    'retry.mjs': `export async function withRetries(fn, maxAttempts) {
  let lastError
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {return await fn(attempt)}
    catch (error) {lastError = error}
  }
  throw lastError
}
`,
    'runner.mjs': `import {withRetries} from './retry.mjs'

export async function runGraph(graph, {maxAttempts = 1} = {}) {
  graph.validate()
  const results = new Map()
  async function exec(id) {
    if (results.has(id)) return results.get(id)
    const node = graph.get(id)
    const depResults = {}
    for (const dep of node.deps) {
      depResults[dep] = await exec(dep)
    }
    const value = await withRetries(attempt => node.run(depResults, attempt), maxAttempts)
    results.set(id, value)
    return value
  }
  for (const node of graph.nodes()) {
    await exec(node.id)
  }
  return Object.fromEntries(results)
}
`,
    'index.mjs': `export {TaskGraph} from './graph.mjs'
export {runGraph} from './runner.mjs'
`,
    'test.mjs': `import assert from 'node:assert/strict'
import {TaskGraph, runGraph} from './index.mjs'

const g = new TaskGraph()
g.add('a', {run: async () => 2})
g.add('b', {deps: ['a'], run: async ({a}) => a + 3})
assert.deepEqual(await runGraph(g), {a: 2, b: 5})
console.log('VISIBLE_PASS')
`,
  }

  const hiddenTest = `import assert from 'node:assert/strict'
import {TaskGraph, runGraph} from './index.mjs'

let passed = 0
// 1. Cycle detection: validate() / runGraph() must reject cycles (direct and multi-hop) instead of recursing forever.
{
  const g = new TaskGraph()
  g.add('a', {deps: ['c'], run: async () => 1})
  g.add('b', {deps: ['a'], run: async () => 2})
  g.add('c', {deps: ['b'], run: async () => 3})
  await assert.rejects(() => runGraph(g), /cycle/i)
  passed++
}

// 2. Diamond DAG deduplication under parallel execution: shared ancestor 'root' MUST run exactly ONCE.
{
  const g = new TaskGraph()
  let rootRuns = 0
  g.add('root', {run: async () => {rootRuns++; await new Promise(r => setTimeout(r, 25)); return 10}})
  g.add('left', {deps: ['root'], run: async ({root}) => root + 1})
  g.add('right', {deps: ['root'], run: async ({root}) => root + 2})
  g.add('join', {deps: ['left', 'right'], run: async ({left, right}) => left + right})
  const out = await runGraph(g)
  assert.equal(rootRuns, 1, 'Diamond ancestor ran ' + rootRuns + ' times')
  assert.deepEqual(out, {root: 10, left: 11, right: 12, join: 23})
  passed++
}

// 3. Parallel branches actually execute concurrently (wall time < sum of branches) and AbortSignal cancels pending retries promptly.
{
  const g = new TaskGraph()
  const started = []
  g.add('p1', {run: async () => {started.push('p1'); await new Promise(r => setTimeout(r, 60)); return 1}})
  g.add('p2', {run: async () => {started.push('p2'); await new Promise(r => setTimeout(r, 60)); return 2}})
  const t0 = Date.now()
  const out = await runGraph(g)
  const elapsed = Date.now() - t0
  assert.deepEqual(out, {p1: 1, p2: 2})
  assert.ok(elapsed < 105, 'Independent nodes did not run in parallel: ' + elapsed + 'ms')
  passed++
}

// 4. Signal abort stops retries immediately without running remaining attempts, and failure aborts sibling/downstream work.
{
  const g = new TaskGraph()
  let attempts = 0
  const ac = new AbortController()
  g.add('flaky', {run: async (_deps, attempt) => {
    attempts = attempt
    if (attempt === 1) ac.abort(new Error('cancelled'))
    throw new Error('boom')
  }})
  await assert.rejects(() => runGraph(g, {maxAttempts: 5, signal: ac.signal}))
  assert.equal(attempts, 1, 'Retry loop ignored AbortSignal and ran ' + attempts + ' attempts')
  passed++
}

console.log(JSON.stringify({passed, total: 4}))
`

  return {
    id: 'code-scheduler-dag',
    track: 'code',
    kind: 'code',
    description: 'Multi-file DAG task scheduler with missing cycle detection, diamond duplicate execution, sequential execution, and uncancellable retries',
    estimatedTokens: Math.round(Object.values(files).reduce((sum, s) => sum + s.length, 0) / 4),
    prompt: `Fix all scheduling invariants across graph.mjs, retry.mjs, and runner.mjs:
1. Cycle detection: TaskGraph.validate() MUST detect and throw an error mentioning "cycle" for any direct or indirect dependency cycle.
2. Parallel diamond execution with single execution guarantee: independent tasks and sibling branches MUST execute concurrently (Promise.all), while shared diamond ancestors MUST execute strictly ONCE (memoize in-flight promises, not just completed results).
3. AbortSignal propagation: runGraph(graph, {maxAttempts, signal}) MUST pass signal to retry logic and abort immediately without executing further retry attempts once aborted (or once any sibling task fails).
Verify with node test.mjs and edge-case checks.`,
    files,
    truth: {kind: 'code', hiddenTest, totalChecks: 4},
  }
}

function controlSingleFile(): BenchmarkCase {
  const files: Record<string, string> = {
    'calc.mjs': `export function discountedTotal(items, percentOff) {
  const subtotal = items.reduce((sum, item) => sum + item.price * item.qty, 0)
  return subtotal - percentOff
}
`,
    'test.mjs': `import assert from 'node:assert/strict'
import {discountedTotal} from './calc.mjs'

assert.equal(discountedTotal([{price: 50, qty: 2}], 10), 90)
assert.equal(discountedTotal([{price: 20, qty: 1}], 25), 15)
console.log('VISIBLE_PASS')
`,
  }
  const hiddenTest = `import assert from 'node:assert/strict'
import {discountedTotal} from './calc.mjs'

let passed = 0
assert.equal(discountedTotal([{price: 50, qty: 2}], 10), 90); passed++
assert.equal(discountedTotal([{price: 20, qty: 1}], 25), 15); passed++
assert.equal(discountedTotal([], 15), 0); passed++
console.log(JSON.stringify({passed, total: 3}))
`
  return {
    id: 'control-single-file',
    track: 'control',
    kind: 'code',
    description: 'Control: simple single-file arithmetic bug completely covered by visible test',
    estimatedTokens: 300,
    prompt: 'Fix discountedTotal in calc.mjs so percentOff applies as a percentage discount rather than subtracting a flat number, and verify with node test.mjs.',
    files,
    truth: {kind: 'code', hiddenTest, totalChecks: 3},
  }
}

export const benchmarkCases: readonly BenchmarkCase[] = [
  ...[releaseExports, suiteOverlap, reviewChurn].map((item): BenchmarkCase => ({
    id: item.id, track: 'repository', kind: 'analysis', description: item.description, prompt: item.prompt,
    files: item.files, estimatedTokens: Math.ceil(Object.values(item.files).join('').length / 4),
    truth: {kind: 'analysis', columns: item.columns, rows: item.expectedRows},
  })),
  // Track 1: Document audit & Context-Rot curve
  makeAuditCase({
    id: 'audit-small',
    track: 'audit',
    description: '8 docs (~12K tokens): 2 active contradictions + 1 superseded decoy',
    seed: 101,
    docCount: 8,
    paragraphsPerDoc: 10,
    contradictions: [
      {entity: 'gateway', field: 'max_payload_mb', docA: 1, valueA: '16MB', docB: 5, valueB: '32MB'},
      {entity: 'sandbox', field: 'idle_timeout_sec', docA: 2, valueA: '300s', docB: 6, valueB: '900s'},
    ],
    authoritative: [
      {entity: 'billing', field: 'grace_period_days', doc: 3, value: '14 days'},
      {entity: 'auth', field: 'token_ttl_min', doc: 4, value: '60m'},
    ],
    decoyDrafts: [
      {doc: 7, status: 'SUPERSEDED', entity: 'billing', field: 'grace_period_days', decoyValue: '3 days'},
    ],
  }),
  makeAuditCase({
    id: 'audit-medium',
    track: 'audit',
    description: '20 docs (~42K tokens): 3 active contradictions + 3 superseded/draft decoys',
    seed: 202,
    docCount: 20,
    paragraphsPerDoc: 14,
    contradictions: [
      {entity: 'gateway', field: 'rate_limit_rpm', docA: 2, valueA: '1200 rpm', docB: 14, valueB: '600 rpm'},
      {entity: 'storage', field: 'snapshot_retention_days', docA: 5, valueA: '30 days', docB: 17, valueB: '90 days'},
      {entity: 'sandbox', field: 'max_pids', docA: 8, valueA: '256', docB: 18, valueB: '512'},
    ],
    authoritative: [
      {entity: 'billing', field: 'minimum_topup_usd', doc: 4, value: '$10'},
      {entity: 'auth', field: 'refresh_window_days', doc: 11, value: '21 days'},
      {entity: 'scheduler', field: 'max_concurrent_jobs', doc: 15, value: '64'},
    ],
    decoyDrafts: [
      {doc: 1, status: 'SUPERSEDED', entity: 'billing', field: 'minimum_topup_usd', decoyValue: '$50'},
      {doc: 9, status: 'DRAFT', entity: 'auth', field: 'refresh_window_days', decoyValue: '7 days'},
      {doc: 19, status: 'SUPERSEDED', entity: 'scheduler', field: 'max_concurrent_jobs', decoyValue: '16'},
    ],
  }),
  makeAuditCase({
    id: 'audit-large',
    track: 'audit',
    description: '40 docs (~95K tokens): 3 buried middle contradictions + 5 decoys (Context Rot test)',
    seed: 303,
    docCount: 40,
    paragraphsPerDoc: 16,
    contradictions: [
      {entity: 'gateway', field: 'tls_min_version', docA: 7, valueA: 'TLS 1.2', docB: 29, valueB: 'TLS 1.3'},
      {entity: 'sandbox', field: 'egress_bandwidth_mbps', docA: 13, valueA: '100 Mbps', docB: 31, valueB: '250 Mbps'},
      {entity: 'storage', field: 'wal_checkpoint_mb', docA: 19, valueA: '64 MB', docB: 36, valueB: '128 MB'},
    ],
    authoritative: [
      {entity: 'billing', field: 'invoice_net_days', doc: 11, value: '30 days'},
      {entity: 'auth', field: 'mfa_recovery_codes', doc: 22, value: '10 codes'},
      {entity: 'browser', field: 'max_contexts', doc: 27, value: '16'},
      {entity: 'mail', field: 'max_attachment_mb', doc: 34, value: '25 MB'},
    ],
    decoyDrafts: [
      {doc: 2, status: 'SUPERSEDED', entity: 'billing', field: 'invoice_net_days', decoyValue: '7 days'},
      {doc: 10, status: 'DRAFT', entity: 'auth', field: 'mfa_recovery_codes', decoyValue: '5 codes'},
      {doc: 18, status: 'SUPERSEDED', entity: 'browser', field: 'max_contexts', decoyValue: '4'},
      {doc: 25, status: 'DRAFT', entity: 'mail', field: 'max_attachment_mb', decoyValue: '10 MB'},
      {doc: 38, status: 'SUPERSEDED', entity: 'gateway', field: 'tls_min_version', decoyValue: 'TLS 1.1'},
    ],
  }),
  makeAuditCase({
    id: 'audit-superseded',
    track: 'audit',
    description: '24 docs (~52K tokens): 2 true contradictions + 3 explicit Supersedes amendments (precision trap)',
    seed: 404,
    docCount: 24,
    paragraphsPerDoc: 14,
    contradictions: [
      {entity: 'pool', field: 'heartbeat_sec', docA: 3, valueA: '15s', docB: 19, valueB: '45s'},
      {entity: 'relay', field: 'max_frame_kb', docA: 8, valueA: '256 KB', docB: 21, valueB: '1024 KB'},
    ],
    authoritative: [
      {entity: 'billing', field: 'sandbox_rate_per_min', doc: 14, value: '$0.004/min', supersedesDoc: 2, oldValue: '$0.008/min'},
      {entity: 'storage', field: 'max_volume_gb', doc: 16, value: '200 GB', supersedesDoc: 5, oldValue: '50 GB'},
      {entity: 'auth', field: 'session_idle_hours', doc: 20, value: '72h', supersedesDoc: 7, oldValue: '12h'},
      {entity: 'scheduler', field: 'cleanup_deadline_ms', doc: 11, value: '5000ms'},
    ],
    decoyDrafts: [
      {doc: 12, status: 'DRAFT', entity: 'scheduler', field: 'cleanup_deadline_ms', decoyValue: '1000ms'},
      {doc: 23, status: 'SUPERSEDED', entity: 'pool', field: 'heartbeat_sec', decoyValue: '5s'},
    ],
  }),

  // Track 2: Multi-file coding with hidden invariant checks
  codeLedgerRace(),
  codeRouterCache(),
  codeSchedulerDag(),

  // Track 3: Peer-reviewed hard scientific benchmarks (OOLONG-Pairs, NoLiMa, LoCoDiff, Commit0/SWE-bench Pro)
  ...scientificCases,

  // Track 4: Honest controls (where 1-loop should match composition)
  makeAuditCase({
    id: 'control-two-docs',
    track: 'control',
    description: 'Control: 2 short docs (~1.5K tokens) with 1 obvious contradiction',
    seed: 505,
    docCount: 2,
    paragraphsPerDoc: 3,
    contradictions: [
      {entity: 'api', field: 'timeout_sec', docA: 0, valueA: '30s', docB: 1, valueB: '60s'},
    ],
    authoritative: [
      {entity: 'api', field: 'version', doc: 0, value: 'v2'},
    ],
    decoyDrafts: [],
  }),
  controlSingleFile(),
]

export async function materializeCase(item: BenchmarkCase, directory: string): Promise<void> {
  for (const [relative, content] of Object.entries(item.files)) {
    const target = join(directory, relative)
    await mkdir(join(target, '..'), {recursive: true})
    await writeFile(target, content, 'utf8')
  }
}

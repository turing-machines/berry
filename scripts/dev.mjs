#!/usr/bin/env node
/**
 * One command to bring the machine up: free the ports, start the core
 * server, start the Expo client, and take everything down together.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const BERRY_PORT = Number(process.env.BERRY_PORT ?? 7777)
const METRO_PORT = Number(process.env.RCT_METRO_PORT ?? 8081)

const c = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
}

// ── free the ports ───────────────────────────────────────────────────────────

const sh = (cmd, args) =>
  spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })

function holders(port) {
  const pids = new Set()

  const lsof = sh('lsof', ['-ti', `tcp:${port}`])
  if (lsof.status === 0) for (const p of lsof.stdout.split('\n')) if (p.trim()) pids.add(Number(p))

  if (pids.size === 0) {
    const fuser = sh('fuser', [`${port}/tcp`])
    if (fuser.status === 0) for (const p of fuser.stdout.split(/\s+/)) if (p.trim()) pids.add(Number(p))
  }

  pids.delete(process.pid)
  return [...pids].filter((p) => Number.isInteger(p) && p > 0)
}

function freePort(port) {
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    const pids = holders(port)
    if (pids.length === 0) return
    console.log(c.dim(`  port ${port} held by ${pids.join(', ')} — ${signal}`))
    for (const pid of pids) {
      try {
        process.kill(pid, signal)
      } catch {
        /* already gone */
      }
    }
    // give the OS a moment to release the socket
    spawnSync('sleep', ['0.4'])
  }
  if (holders(port).length) console.log(c.red(`  port ${port} is still held — start may fail`))
}

// ── preflight ────────────────────────────────────────────────────────────────

if (!existsSync(join(ROOT, '.env'))) {
  console.error(c.red('no .env — berry needs OPENROUTER_API_KEY'))
  process.exit(1)
}
if (!existsSync(join(ROOT, 'app', 'node_modules'))) {
  console.error(c.red('app dependencies missing — run: npm --prefix app install'))
  process.exit(1)
}

console.log(c.bold('berry dev'))

// The write-scope degrades honestly: a guarantee that silently
// evaporates is worse than none — the boot states the weather once.
if (spawnSync('bwrap', ['--version'], { stdio: 'ignore' }).status !== 0)
  console.log(
    c.dim(
      '  sandbox: bubblewrap is not installed — runs write anywhere the user can; `sudo apt install bubblewrap` arms the write-scope',
    ),
  )

// ── a fresh machine ──────────────────────────────────────────────────────────

if (process.argv.includes('--fresh')) {
  const home = process.env.BERRY_HOME ?? join(ROOT, '.berry')
  if (existsSync(home)) {
    const tape = join(home, 'tape.jsonl')
    const blocks = existsSync(tape)
      ? readFileSync(tape, 'utf8').split('\n').filter(Boolean).length
      : 0
    rmSync(home, { recursive: true, force: true })
    console.log(
      c.dim(`  wiped the machine home — ${blocks} blocks gone, with its blobs, registers, index, seed and workshop`),
    )
  }
  console.log(c.dim('  the machine will boot from the stock seed'))
}

// ── infra: check the manifests, raise what is down (infra/) ─────────────────

// The machine leans on services declared in infra/docker-compose.yml —
// checked by health, raised only when absent, so an already-running
// provider (whoever owns it) is reused, never fought over.
async function ensureInfra() {
  const embedUrl = process.env.EMBED_URL ?? readEnvFile('EMBED_URL')
  if (!embedUrl) return console.log(c.dim('  infra: no EMBED_URL — recall runs on the built-in trigram embedder'))
  // Two probes, two questions. READINESS is /health — but TEI routes it
  // through the inference queue, so a busy embedder times it out BY
  // DESIGN. LIVENESS is /info: metadata off the router thread, 1-2ms
  // even under full load. Only both silent says the process itself is
  // stuck.
  const health = embedUrl.replace(/\/embed\/?$/, '/health')
  const info = embedUrl.replace(/\/embed\/?$/, '/info')
  const probe = async (url, ms = 2000) => {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(ms) })
      return r.ok
    } catch {
      return false
    }
  }
  const up = (ms = 2000) => probe(health, ms)
  if (await up()) return console.log(c.dim(`  infra: embedder ok at ${health}`))
  const manifest = join(ROOT, 'infra', 'docker-compose.yml')
  // Every state of the manifest's containers, one docker walk — the
  // diagnosis below reads it, never guesses from the health probe alone.
  const services = () => {
    const q = spawnSync('docker', ['compose', '-f', manifest, 'ps', '-aq'], { encoding: 'utf8' })
    if (q.status !== 0) return []
    const out = []
    for (const id of q.stdout.trim().split('\n').filter(Boolean)) {
      const i = spawnSync('docker', ['inspect', id, '--format', '{{.Name}}\t{{.State.Status}}'], {
        encoding: 'utf8',
      })
      if (i.status !== 0) continue
      const [name, status] = i.stdout.trim().split('\t')
      out.push({ name: name.replace(/^\//, ''), status })
    }
    return out
  }
  // Health silence over a RUNNING container has three truths, told
  // apart without ever punishing work: BUSY answers /info in
  // milliseconds while the embed queue grinds; STARTING has no server
  // yet but its log flows (model loading); only WEDGED — no /info, no
  // log line for five minutes — is restarted, because restarting a
  // working container reloads the model and re-grinds the backlog: it
  // manufactures the very outage it claims to heal (the restart-loop
  // evening: three restarts of an embedder that was merely embedding).
  const running = services().filter((s) => s.status === 'running')
  if (running.length) {
    if (await probe(info))
      return console.log(
        c.dim(
          '  infra: embedder is BUSY — alive (/info answers) with a deep embed queue; starting now, recall catches up on its own',
        ),
      )
    const quiet = []
    for (const s of running) {
      const log = spawnSync('docker', ['logs', '--since', '300s', s.name], { encoding: 'utf8' })
      if (`${log.stdout ?? ''}${log.stderr ?? ''}`.trim()) {
        console.log(
          c.dim(`  infra: ${s.name} is starting up (log alive, no server yet) — not touched; recall catches up`),
        )
      } else quiet.push(s)
    }
    if (!quiet.length) return
    console.log(
      c.red(
        `  infra: ${quiet.map((s) => s.name).join(', ')}: running, yet no /health, no /info, no log line for 5 minutes — wedged, restarting`,
      ),
    )
    for (const s of quiet)
      spawnSync('docker', ['restart', s.name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } else {
    console.log(c.dim('  infra: embedder is down — raising infra/docker-compose.yml'))
    const compose = spawnSync('docker', ['compose', '-f', manifest, 'up', '-d'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    if (compose.status !== 0) {
      console.log(c.red(`  infra: docker compose failed — recall will degrade honestly until the embedder is up`))
      if (compose.stderr) console.log(c.dim(`  ${compose.stderr.trim().split('\n').slice(-2).join('\n  ')}`))
      return
    }
  }
  // A service that keeps dying after the raise is not warming — it is
  // sick, and waiting on it is lying to the operator (a DNS-broken
  // embedder once ate 60s of every start while "raising"). The wait is
  // for the honest slow path alone: a first pull downloading the model.
  const sick = () =>
    services().filter((s) => ['restarting', 'exited', 'dead'].includes(s.status))
  for (let waited = 0; waited < 60_000; waited += 2000) {
    if (await up()) return console.log(c.dim('  infra: embedder is up'))
    const bad = sick()
    if (bad.length) {
      for (const s of bad) {
        const log = spawnSync('docker', ['logs', '--tail', '5', s.name], { encoding: 'utf8' })
        const lines = `${log.stdout}\n${log.stderr}`
          .replace(/\x1b\[[0-9;]*m/g, '')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
        const cause = lines.find((l) => /error/i.test(l)) ?? lines.at(-1) ?? ''
        console.log(
          c.red(`  infra: ${s.name} is ${s.status} — not waiting on it${cause ? ` (${cause.slice(0, 140)})` : ''}`),
        )
      }
      return console.log(
        c.dim('  starting without it — recall degrades honestly; fix the cause, then: docker compose -f infra/docker-compose.yml up -d'),
      )
    }
    // The wait is never silent: a quiet minute reads as a hang (the very
    // report that led here) — the heartbeat states what is being waited on.
    if (waited > 0 && waited % 10_000 === 0)
      console.log(c.dim(`  infra: still warming (${waited / 1000}s) — model loading; the machine starts once it answers`))
    spawnSync('sleep', ['2'])
  }
  console.log(c.red('  infra: embedder still warming after 60s — starting anyway; recall catches up by itself'))
}

function readEnvFile(key) {
  try {
    const m = readFileSync(join(ROOT, '.env'), 'utf8').match(new RegExp(`^${key}=(.*)$`, 'm'))
    return m ? m[1].trim() : undefined
  } catch {
    return undefined
  }
}

await ensureInfra()

freePort(BERRY_PORT)
freePort(METRO_PORT)

// ── start ────────────────────────────────────────────────────────────────────

const children = []

function start(name, cmd, args, opts = {}) {
  const child = spawn(cmd, args, {
    cwd: ROOT,
    env: { ...process.env, FORCE_COLOR: '1' },
    stdio: ['ignore', 'inherit', 'inherit'],
    ...opts,
  })
  child.on('exit', (code, signal) => {
    if (shuttingDown) return
    console.log(c.red(`\n${name} exited (${signal ?? code}) — bringing everything down`))
    shutdown(typeof code === 'number' ? code : 1)
  })
  children.push({ name, child })
  return child
}

let shuttingDown = false
function shutdown(code = 0) {
  if (shuttingDown) return
  shuttingDown = true
  for (const { child } of children) {
    if (child.exitCode === null && !child.killed) {
      try {
        child.kill('SIGTERM')
      } catch {
        /* already gone */
      }
    }
  }
  setTimeout(() => {
    for (const { child } of children) {
      try {
        child.kill('SIGKILL')
      } catch {
        /* already gone */
      }
    }
    process.exit(code)
  }, 1200).unref()
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
process.on('exit', () => {
  for (const { child } of children) {
    try {
      child.kill('SIGKILL')
    } catch {
      /* already gone */
    }
  }
})

start('core', process.execPath, ['--env-file=.env', 'server.ts'])
// The recall projection tails the tape beside the port (docs/recall.md);
// without it the seed's recall instrument fails honestly.
start('recall', process.execPath, ['--env-file=.env', 'indexer/serve.ts'])
start('expo', 'npx', ['expo', 'start'], {
  cwd: join(ROOT, 'app'),
  stdio: ['inherit', 'inherit', 'inherit'], // expo's interactive keys need stdin
})

// ── where to reach it ────────────────────────────────────────────────────────

const lanAddress = () => {
  const candidates = Object.values(networkInterfaces())
    .flat()
    .filter((n) => n && n.family === 'IPv4' && !n.internal)
    .map((n) => n.address)
  // Prefer a real LAN address over container/virtual bridges.
  return (
    candidates.find((a) => !/^(172\.1[7-9]|172\.2\d|172\.3[01]|10\.88)\./.test(a)) ??
    candidates[0] ??
    'localhost'
  )
}

function banner() {
  const lan = lanAddress()
  console.log(
    [
      '',
      c.bold('  berry is up'),
      `    ${c.dim('chat  ')} ${c.bold(`http://localhost:${METRO_PORT}`)}  ${c.dim('← open in a browser (press w)')}`,
      `    ${c.dim('phone ')} exp://${lan}:${METRO_PORT}  ${c.dim('← Expo Go, same network')}`,
      `    ${c.dim('core')} ws://localhost:${BERRY_PORT}  ${c.dim(`· http://localhost:${BERRY_PORT}/state`)}`,
      '',
    ].join('\n'),
  )
}

banner()
// Metro paints its own banner a few seconds in; repeat ours so it stays visible.
setTimeout(banner, 7000).unref()

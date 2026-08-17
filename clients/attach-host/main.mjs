#!/usr/bin/env node
// Attach host — CLIENT software (runs beside the user, never on the
// model's workspace). It makes a real, headed browser hostable on the
// machine's attach road (§12.8):
//
//   your browser (CDP)  <->  this bridge  <->  machine /attach/<host>
//
// It ANNOUNCES itself (an ephemeral fact the model reads in the
// ANNOUNCEMENTS region), rides the machine's notice wire (WebSocket
// at /events) and re-reads /processes for attach-road views on each
// wake — there is no polling road — and for each view pumps bytes
// between the machine's host wire (the framed side: '0' relay, '1'
// control) and the browser's CDP WebSocket. The model's driving tool sits on the other side of the
// machine and never learns the browser's address.
//
// THE BROWSER MATERIALIZES ON DEMAND: with no --cdp given, the bridge
// launches a headed browser itself the moment the first attach view
// appears — found on PATH or the Playwright shelf, opened with a
// dedicated profile and --remote-debugging-port=0 (the port read back
// from the profile's DevToolsActivePort file, the CDP canon). Closing
// the window is fine; the next view launches it again. `npm run dev`
// starts this bridge, so the attach road works with zero manual steps.
//
// What this grants: the model drives THE BROWSER YOU ARE LOOKING AT.
// The dedicated profile keeps it apart from your daily browsing; pass
// --cdp to bridge an already-running browser (your own profile — the
// weakest-isolation mode, §12.8) instead of launching one.
//
// THE RECIPE SEAM: the pump, the tenancy and the wake are protocol-
// agnostic — what varies per application is only HOW to reach its
// wire, and that is DATA, not code. The browser recipe is built in;
// any other application rides the generic recipe:
//   --wire <ws://…|tcp://host:port|unix:/path>   operator-managed app, connect only
//   --launch "<command>" --wire-file <path>      launch on demand; the app writes
//                                                its wire address into the file
//
// THE RESERVATION (§12.8): this bridge announces its OWN offer and
// hosts exactly the views reserved to it — never a racer: a view the
// model reserved to the desktop shell's offer is the desktop's in any
// scheduling order, and the machine refuses this bridge at the wire
// if it knocks anyway. Name a view to this bridge by spawning with
// view: { transport: "attach", offer: "<this bridge's offer>" }.
//
// Usage:
//   node clients/attach-host/main.mjs [--machine http://127.0.0.1:4400]
//     [--head main] [--client attach-host]
//     [--offer <name>]                  the announced offer (default external-browser; generic recipe: external-app)
//     [--cdp http://127.0.0.1:9222]     bridge an existing browser; disables launching
//     [--profile <dir>]                 launched-browser profile (default ~/.berry-attach-profile)
//     [--wire <endpoint>]               generic: the application's own wire, operator-managed
//     [--launch "<cmd>"] [--wire-file <path>]  generic: launch recipe + wire-address file
import { spawn } from 'node:child_process'
import { connect as netConnect } from 'node:net'
import { access, readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const args = new Map()
{
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i]
    const value = argv[i + 1]
    if (typeof flag !== 'string' || !flag.startsWith('--') || typeof value !== 'string') {
      console.error(`unknown or incomplete option ${flag ?? ''}`)
      process.exit(2)
    }
    args.set(flag.slice(2), value)
  }
}

const MACHINE = (args.get('machine') ?? 'http://127.0.0.1:4400').replace(/\/$/, '')
const EXPLICIT_CDP = args.get('cdp')?.replace(/\/$/, '')
const HEAD = args.get('head') ?? 'main'
const CLIENT = args.get('client') ?? 'attach-host'
const PROFILE = args.get('profile') ?? join(homedir(), '.berry-attach-profile')
// The generic recipe (data, never code): present means this bridge
// hosts an arbitrary application instead of the built-in browser.
const RECIPE = {
  wire: args.get('wire'),
  launch: args.get('launch'),
  wireFile: args.get('wire-file'),
}
const GENERIC = RECIPE.wire !== undefined || RECIPE.launch !== undefined || RECIPE.wireFile !== undefined
if (GENERIC && RECIPE.wire === undefined && (RECIPE.launch === undefined || RECIPE.wireFile === undefined)) {
  console.error('generic recipe needs either --wire <endpoint>, or both --launch "<cmd>" and --wire-file <path>')
  process.exit(2)
}
// §12.8: the bridge's OWN announced offer — the machine reserves each
// view to exactly one offer, and this bridge takes only its own.
const OFFER = args.get('offer') ?? (GENERIC ? 'external-app' : 'external-browser')

const STREAM_RETRY_MS = 1500
/** A few missed door beats (server NOTICE_BEAT_MS = 25s). */
const STREAM_SILENCE_MS = 90_000
const ANNOUNCE_MS = 60_000
const REHOST_HOLDOFF_MS = 1500
const FAIL_BACKOFF_MS = 5000
const FAIL_BACKOFF_CAP_MS = 300_000
const LAUNCH_WAIT_MS = 15_000

/** view url -> live hosting session (or a holdoff timestamp) */
const hosted = new Map()
let cdpBase = EXPLICIT_CDP
let browserName = ''
let browserChild
let launching = false

const log = (text) => console.log(`[attach-host] ${text}`)

const versionAt = async (base) => {
  const answer = await fetch(`${base}/json/version`)
  if (!answer.ok) throw new Error(`CDP answered ${answer.status}`)
  return await answer.json()
}

// A headed browser, found the same way the workspace adapter finds its
// headless one — PATH names first, then the Playwright shelf (full
// chromium builds only: headless_shell cannot open a window).
const browserExecutable = async () => {
  const pinned = process.env.BERRY_ATTACH_BROWSER
  if (typeof pinned === 'string' && pinned !== '') return pinned
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome', 'brave-browser']
  const dirs = (process.env.PATH ?? '').split(':').filter(Boolean)
  for (const name of names) {
    for (const dir of dirs) {
      const candidate = join(dir, name)
      try {
        await access(candidate)
        return candidate
      } catch {}
    }
  }
  const shelf = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache', 'ms-playwright')
  const entries = await readdir(shelf).catch(() => [])
  const builds = entries
    .filter((entry) => /^chromium-\d+$/.test(entry))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
  for (const build of builds) {
    // The shelf's layout moved under us once: newer builds unpack to
    // chrome-linux64/ while the probe knew only chrome-linux/ — two
    // full Chromium builds sat on the shelf while this bridge said
    // "no headed browser found" every two seconds.
    for (const tail of ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium']) {
      const candidate = join(shelf, build, tail)
      try {
        await access(candidate)
        return candidate
      } catch {}
    }
  }
  throw new Error('no headed browser found — install one (e.g. `npx playwright install chromium`) or point BERRY_ATTACH_BROWSER at an executable, or bridge your own browser with --cdp')
}

// Launch with --remote-debugging-port=0 and read the real port back
// from the profile's DevToolsActivePort file — the CDP canon; a fixed
// port would race whatever else holds it.
const launchBrowser = async () => {
  const executable = await browserExecutable()
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new Error('no display — a headed browser cannot open a window here; run the bridge where a desktop exists, or bridge a remote browser with --cdp')
  }
  log(`launching ${executable}`)
  const child = spawn(executable, [`--remote-debugging-port=0`, `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], {
    stdio: ['ignore', 'ignore', 'ignore'],
  })
  child.once('exit', () => {
    if (browserChild === child) {
      browserChild = undefined
      if (cdpBase !== EXPLICIT_CDP) cdpBase = undefined
      log('browser window closed — the next attach view relaunches it')
    }
  })
  browserChild = child
  const deadline = Date.now() + LAUNCH_WAIT_MS
  while (Date.now() < deadline) {
    try {
      const active = await readFile(join(PROFILE, 'DevToolsActivePort'), 'utf8')
      const port = Number(active.split('\n')[0])
      if (Number.isInteger(port) && port > 0) {
        const base = `http://127.0.0.1:${port}`
        await versionAt(base) // the port file may be a previous run's leftover until CDP answers
        return base
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 200))
  }
  child.kill('SIGTERM')
  throw new Error('the launched browser never opened its CDP wire')
}

let appChild
let appLaunchedAt = 0

/** The generic recipe's endpoint: an operator-managed --wire wins; a
 * --launch command runs on demand (relaunched if it died) and the app
 * states its own wire address in --wire-file — freshness proven by
 * mtime, the same canon as DevToolsActivePort. */
const genericEndpoint = async () => {
  if (RECIPE.wire !== undefined) return RECIPE.wire
  if (appChild === undefined) {
    log(`launching recipe: ${RECIPE.launch}`)
    appLaunchedAt = Date.now()
    const child = spawn('sh', ['-c', RECIPE.launch], { stdio: ['ignore', 'ignore', 'ignore'] })
    child.once('exit', () => {
      if (appChild === child) {
        appChild = undefined
        log('recipe application exited — the next attach view relaunches it')
      }
    })
    appChild = child
  }
  const deadline = Date.now() + LAUNCH_WAIT_MS
  while (Date.now() < deadline) {
    try {
      const fresh = await stat(RECIPE.wireFile)
      if (fresh.mtimeMs >= appLaunchedAt - 1000) {
        const content = (await readFile(RECIPE.wireFile, 'utf8')).trim()
        if (content !== '') return content
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`the recipe application never stated its wire in ${RECIPE.wireFile}`)
}

/** One adapter shape over every wire scheme — the pump never learns
 * which: ws(s):// speaks frames, tcp:// and unix: speak raw bytes. */
const connectAppWire = (endpoint) =>
  new Promise((resolve, reject) => {
    if (/^wss?:\/\//.test(endpoint)) {
      const socket = new WebSocket(endpoint)
      socket.binaryType = 'arraybuffer'
      socket.onopen = () =>
        resolve({
          send: (data) => socket.send(data),
          close: () => { try { socket.close() } catch {} },
          onMessage: (handler) => (socket.onmessage = (event) => handler(event.data)),
          onClose: (handler) => { socket.onclose = handler; socket.onerror = handler },
        })
      socket.onerror = () => reject(new Error(`the application wire refused the connection (${endpoint})`))
      return
    }
    const target = endpoint.startsWith('unix:') ? { path: endpoint.slice('unix:'.length) } : (() => {
      const url = new URL(endpoint)
      if (url.protocol !== 'tcp:') throw new Error(`unknown wire scheme: ${endpoint} — ws(s)://, tcp://host:port or unix:/path`)
      return { host: url.hostname, port: Number(url.port) }
    })()
    const socket = netConnect(target)
    socket.once('connect', () =>
      resolve({
        send: (data) => socket.write(typeof data === 'string' ? Buffer.from(data) : Buffer.from(data)),
        close: () => socket.destroy(),
        onMessage: (handler) => socket.on('data', (chunk) => handler(chunk)),
        onClose: (handler) => { socket.once('close', handler); socket.once('error', handler) },
      }),
    )
    socket.once('error', (error) => reject(new Error(`the application wire refused the connection (${endpoint}): ${error?.message ?? error}`)))
  })

// The browser materializes on demand: an answering endpoint wins; an
// explicit --cdp is waited on, never launched over; otherwise launch.
const ensureBrowser = async () => {
  if (cdpBase !== undefined) {
    try {
      const version = await versionAt(cdpBase)
      browserName = version.Browser ?? browserName
      return
    } catch {
      if (EXPLICIT_CDP !== undefined) throw new Error(`no browser CDP at ${EXPLICIT_CDP} — start it, e.g. google-chrome --remote-debugging-port=9222`)
      cdpBase = undefined
    }
  }
  if (launching) throw new Error('browser launch already in flight')
  launching = true
  try {
    cdpBase = await launchBrowser()
    const version = await versionAt(cdpBase)
    browserName = version.Browser ?? ''
    log(`browser up: ${browserName} at ${cdpBase}`)
  } finally {
    launching = false
  }
}

// The announcement is a FACT, probed before it is spoken: a bridge
// that cannot possibly host (no browser installed, no display) must
// not promise the attach road — a model once chose attach off a
// promise while this bridge failed every two seconds behind it.
const ability = async () => {
  if (GENERIC) {
    return { able: true, how: RECIPE.wire !== undefined ? `bridging the application wire at ${RECIPE.wire}` : `launching the operator's recipe on demand` }
  }
  if (EXPLICIT_CDP !== undefined) return { able: true, how: `bridging ${browserName || 'a CDP browser'}` }
  if (cdpBase !== undefined) return { able: true, how: `bridging ${browserName || 'a launched browser'}` }
  try {
    await browserExecutable()
  } catch (error) {
    return { able: false, why: String(error?.message ?? error) }
  }
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return { able: false, why: 'no display — a headed browser cannot open a window here' }
  }
  return { able: true, how: 'a headed browser launches on demand' }
}

const announce = async () => {
  try {
    const can = await ability()
    // The pinned driving recipe rides the announcement — the facade's
    // owner owns its compatibility matrix (the browser wire here is a
    // FULL browser-level CDP, unlike a one-pane facade).
    const recipe = GENERIC ? '' : ' Drive it with exactly: npx -y @playwright/mcp@0.0.79 --cdp-endpoint {env:BERRY_VIEW_WIRE}.'
    const statement = can.able
      ? `${GENERIC ? 'attachable application' : 'attachable browser'} in an EXTERNAL window (offer "${OFFER}"): ${can.how} — views reserved to this offer on head "${HEAD}" are hosted while this bridge runs.${recipe}`
      : `attach hosting UNAVAILABLE from this bridge: ${can.why} — do not reserve views to offer "${OFFER}"; the cast road (tools/shared_browser) serves meanwhile`
    await fetch(`${MACHINE}/announce`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // §12.13: the offer is a structural fact — the model copies its
      // name into a spawn ask; the machine matches it by equality.
      body: JSON.stringify({
        client: CLIENT,
        statement,
        ...(can.able ? { attach: [{ offer: OFFER, wire: GENERIC ? 'app' : 'cdp', presentation: 'window' }] } : {}),
      }),
    })
  } catch {
    // the machine being down is the notice wire's news (the reconnect
    // re-announces), not the announcer's
  }
}

const host = async (view) => {
  // The endpoint by recipe: generic states its own wire; the built-in
  // browser recipe resolves through the CDP canon. Past this line the
  // pump never learns which — one adapter, opaque bytes.
  let endpoint
  if (GENERIC) {
    endpoint = await genericEndpoint()
  } else {
    await ensureBrowser()
    const version = await versionAt(cdpBase)
    endpoint = version.webSocketDebuggerUrl
    if (typeof endpoint !== 'string') throw new Error('CDP /json/version answered no webSocketDebuggerUrl')
  }
  // §12.8 reservation and tenancy: the wire states who hosts AND which
  // offer it fulfills — the machine admits only the reserved offer and
  // holds this bridge's own views for it, other clients' against it.
  const machineUrl = `${view.url.replace(/^http/, 'ws')}${view.url.includes('?') ? '&' : '?'}client=${encodeURIComponent(CLIENT)}&offer=${encodeURIComponent(OFFER)}`

  const app = await connectAppWire(endpoint)
  const machine = new WebSocket(machineUrl)
  machine.binaryType = 'arraybuffer'
  let open = true
  const teardown = (reason) => {
    if (!open) return
    open = false
    app.close()
    try { machine.close() } catch {}
    hosted.set(view.url, { holdoffUntil: Date.now() + REHOST_HOLDOFF_MS })
    log(`unhosted "${view.title}" (${reason})`)
  }
  try {
    await new Promise((resolve, reject) => { machine.onopen = resolve; machine.onerror = () => reject(new Error('machine host wire refused the connection')) })
  } catch (error) {
    app.close()
    throw error
  }
  app.onMessage((data) => {
    if (typeof data === 'string') machine.send(`0${data}`)
    else {
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      const framed = new Uint8Array(bytes.byteLength + 1)
      framed[0] = 0x30
      framed.set(bytes, 1)
      machine.send(framed)
    }
  })
  machine.onmessage = (event) => {
    if (typeof event.data === 'string') {
      if (event.data.startsWith('0')) app.send(event.data.slice(1))
      else if (event.data.startsWith('1')) {
        try {
          const control = JSON.parse(event.data.slice(1))
          if (control.status !== undefined) log(`"${view.title}": focus holder = ${control.status.holder ?? 'nobody'}`)
          if (control.end !== undefined) teardown('view ended')
        } catch {}
      }
      return
    }
    const bytes = new Uint8Array(event.data)
    if (bytes[0] === 0x30) app.send(bytes.subarray(1))
  }
  app.onClose(() => teardown('application wire closed'))
  machine.onclose = (event) => teardown(`machine wire closed${event.code ? ` (${event.code} ${event.reason ?? ''})` : ''}`)
  machine.onerror = () => teardown('machine wire error')
  hosted.set(view.url, { teardown })
  log(`hosting "${view.title}" — the machine's driver now reaches the application`)
}

const sweep = async () => {
  let page
  try {
    const answer = await fetch(`${MACHINE}/processes?head=${encodeURIComponent(HEAD)}`)
    if (!answer.ok) return
    page = await answer.json()
  } catch {
    return
  }
  const wanted = new Map()
  for (const entry of page.processes ?? []) {
    if (entry.view?.transport === 'attach') {
      wanted.set(entry.view.url, {
        url: entry.view.url,
        title: entry.view.title,
        offer: entry.view.attach?.offer,
        hosted: entry.view.attach?.hostConnected === true,
        holder: typeof entry.view.attach?.host === 'string' ? entry.view.attach.host : undefined,
      })
    }
  }
  for (const [url, view] of wanted) {
    const held = hosted.get(url)
    if (held?.teardown !== undefined) continue
    if (held?.holdoffUntil !== undefined && Date.now() < held.holdoffUntil) continue
    // THE RESERVATION (§12.8): a view is this bridge's ONLY when it is
    // reserved to this bridge's own offer — the machine enforces the
    // same law at the wire, so knocking anyway would just be refused.
    // Stated once, then quiet (the race class: a fallback grabbing a
    // desktop-reserved view popped an external browser nobody asked
    // for).
    if (view.offer !== OFFER) {
      if (held?.yieldedTo !== (view.offer ?? '?')) {
        log(`"${view.title}" is reserved to offer "${view.offer ?? '?'}" — not this bridge's (offer "${OFFER}")`)
        hosted.set(url, { yieldedTo: view.offer ?? '?' })
      }
      continue
    }
    // A live host of the right offer is this bridge or a twin holding
    // tenancy; either way there is nothing to take.
    if (view.hosted) continue
    // Sticky tenancy within the offer: a departed twin's view waits
    // for that client identity; the machine refuses a stranger.
    if (view.holder !== undefined && view.holder !== CLIENT) {
      if (held?.yieldedTo !== view.holder) {
        log(`"${view.title}" belongs to client "${view.holder}" — waiting for it (a departed host's view never migrates silently)`)
        hosted.set(url, { yieldedTo: view.holder })
      }
      continue
    }
    try {
      await host(view)
      if (held?.failure !== undefined) void announce() // ability may have returned — restate the fact
    } catch (error) {
      // A failure is STATED ONCE and retried with exponential backoff —
      // the same line every two seconds is a wall, not a diagnosis; it
      // speaks again only when the reason changes or hosting succeeds.
      const reason = String(error?.message ?? error)
      const delay = held?.failure?.reason === reason ? Math.min((held.failure.delayMs ?? FAIL_BACKOFF_MS) * 2, FAIL_BACKOFF_CAP_MS) : FAIL_BACKOFF_MS
      if (held?.failure?.reason !== reason) {
        log(`cannot host "${view.title}": ${reason} — retrying quietly (backoff up to ${FAIL_BACKOFF_CAP_MS / 1000}s)`)
        void announce() // the announcement follows the probed truth
      }
      hosted.set(url, { holdoffUntil: Date.now() + delay, failure: { reason, delayMs: delay } })
    }
  }
  for (const [url, held] of hosted) {
    if (!wanted.has(url)) {
      held.teardown?.('view withdrawn')
      hosted.delete(url)
    }
  }
  // A holdoff or backoff expiring is this bridge's OWN schedule, not
  // the machine's news — arm a one-shot wake for the soonest one so
  // event-driven quiet never strands a rehost until the safety sweep.
  const soonest = Math.min(...[...hosted.values()].map((held) => held.holdoffUntil ?? Infinity))
  clearTimeout(holdoffTimer)
  if (Number.isFinite(soonest)) holdoffTimer = setTimeout(() => void runSweeps(), Math.max(50, soonest - Date.now()))
}

// Sweeps never overlap and never drop a wake: one runner, a dirty
// flag, and a short debounce so a notice burst costs one read.
let sweeping = false
let sweepAgain = false
let holdoffTimer
let wakeDebounce
const runSweeps = async () => {
  if (sweeping) {
    sweepAgain = true
    return
  }
  sweeping = true
  try {
    do {
      sweepAgain = false
      await sweep()
    } while (sweepAgain)
  } finally {
    sweeping = false
  }
}
const wake = () => {
  clearTimeout(wakeDebounce)
  wakeDebounce = setTimeout(() => void runSweeps(), 200)
}

// THE WAKE ROAD — the machine's ONE event wire (WebSocket at
// /events): a notice fires only when state changed (a view appeared,
// moved, or lost its host) and the sweep decides against /processes.
// There is NO polling road: the door's beat proves the wire lives,
// silence past a few beats tears it, and every (re)connect sweeps
// once to cover whatever a torn wire dropped. A thousand idle bridges
// must cost the door a thousand held sockets, never five hundred
// requests a second.
let stated = false
const watch = () => {
  // Only the kind this bridge's world moves on: the process registry.
  // A streaming pass's delta/state torrent is not an attach event (it
  // once swept /processes every heartbeat of a generation).
  const socket = new WebSocket(`${MACHINE.replace(/^http/, 'ws')}/events?kinds=processes`)
  let silence
  const armSilence = () => {
    clearTimeout(silence)
    silence = setTimeout(() => socket.close(), STREAM_SILENCE_MS)
    silence.unref?.()
  }
  socket.onopen = () => {
    armSilence()
    if (!stated) {
      log('riding the machine notice wire — sweeps happen only when state changes')
      stated = true
    }
    void runSweeps() // catch up on whatever moved while the wire was down
  }
  socket.onmessage = (message) => {
    armSilence()
    try {
      if (JSON.parse(String(message.data)).kind === 'beat') return // liveness only — never a wake
    } catch {
      return
    }
    wake()
  }
  socket.onerror = () => socket.close()
  socket.onclose = () => {
    clearTimeout(silence)
    const retry = setTimeout(watch, STREAM_RETRY_MS)
    retry.unref?.()
  }
}

const main = async () => {
  if (EXPLICIT_CDP !== undefined) {
    try {
      await ensureBrowser()
      log(`bridging ${browserName} at ${EXPLICIT_CDP} to ${MACHINE} (head "${HEAD}")`)
    } catch (error) {
      log(`${error?.message ?? error} — waiting for it`)
    }
  } else {
    log(`ready — ${MACHINE} (head "${HEAD}"); a headed browser launches when the first attach view appears`)
  }
  await announce()
  setInterval(announce, ANNOUNCE_MS)
  watch()
  await runSweeps()
  process.once('SIGINT', () => {
    for (const held of hosted.values()) held.teardown?.('bridge stopped')
    browserChild?.kill('SIGTERM')
    appChild?.kill('SIGTERM')
    process.exit(0)
  })
  process.once('SIGTERM', () => {
    for (const held of hosted.values()) held.teardown?.('bridge stopped')
    browserChild?.kill('SIGTERM')
    appChild?.kill('SIGTERM')
    process.exit(0)
  })
}

await main()

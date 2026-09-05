import { parseJson } from "../utils/parse-json.cjs"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { createServer } from "node:http"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { extname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import WebSocket from "ws"
import { gameArtifact, type GameArtifact } from "./game-artifact.ts"

export type GameAction = Readonly<{ keys: readonly string[]; ms: number }>
type Value = Record<string, unknown>
export type BrowserFrame = Readonly<{
  state: unknown; observed: { draws: number; rms: number }; title: string
  viewport: { width: number; height: number }
  surfaces: { x: number; y: number; width: number; height: number }[]
  dom: string; accessibility: unknown; timestamp: number; screenshot: string; screenshotHash: string
}>
export type BrowserResult = Readonly<{
  ok: boolean; artifact: string; checks: Record<string, boolean>
  errors: readonly string[]; console: readonly unknown[]; network: readonly unknown[]
  frames: readonly BrowserFrame[]; actions: readonly GameAction[]; screenshots: readonly string[]
  audio: readonly string[]; truncated: boolean; evidence: string
}>
const keys: Readonly<Record<string, number>> = { Enter: 13, Space: 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Escape: 27, KeyM: 77, KeyR: 82 }
const mime: Readonly<Record<string, string>> = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".wav": "audio/wav", ".mp3": "audio/mpeg", ".ogg": "audio/ogg" }
export const gameState = (value: unknown): Value | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null
  const raw = value as Value, phase = raw["phase"] ?? raw["state"] ?? raw["mode"]
  return { ...raw, phase: raw["paused"] === true ? "paused" : ["play", "gameplay", "running"].includes(String(phase)) ? "playing" : ["win", "victory"].includes(String(phase)) ? "won" : phase, player: raw["player"] ?? raw["hero"] ?? raw }
}
export const gameActions = (value: unknown): readonly GameAction[] => {
  if (!Array.isArray(value) || value.length > 100) throw new Error("actions must be an array of at most 100 entries")
  return value.map((action: unknown) => {
    if (typeof action !== "object" || action === null) throw new Error("action must be an object")
    const held = action as Value
    if (!Array.isArray(held["keys"]) || held["keys"].some(key => typeof key !== "string" || keys[key] === undefined)) throw new Error("unsupported keyboard key")
    if (!Number.isSafeInteger(held["ms"]) || (held["ms"] as number) < 0 || (held["ms"] as number) > 2000) throw new Error("action.ms must be from 0 through 2000")
    return { keys: held["keys"] as string[], ms: held["ms"] as number }
  })
}
export const smokeActions: readonly GameAction[] = [
  { keys: ["Enter"], ms: 100 }, { keys: [], ms: 800 }, { keys: ["ArrowRight"], ms: 120 },
  { keys: ["Space"], ms: 120 }, { keys: [], ms: 1000 },
  { keys: ["Escape"], ms: 100 }, { keys: [], ms: 300 }, { keys: ["Escape"], ms: 100 },
  { keys: ["KeyM"], ms: 100 }, { keys: [], ms: 700 }, { keys: ["KeyM"], ms: 100 }, { keys: [], ms: 700 },
]
// Assertions concern consequences of real input, not the agent's chosen call trace.
export const browserChecks = (frames: readonly BrowserFrame[], actions: readonly GameAction[], errors: readonly string[], truncated: boolean): Record<string, boolean> => {
  const states = frames.map(frame => gameState(frame.state))
  const player = (i: number) => states[i]?.["player"] as Value | undefined
  const n = (i: number, k: string) => typeof player(i)?.[k] === "number" ? player(i)![k] as number : NaN
  const grounded = (i: number) => player(i)?.["grounded"] === true || player(i)?.["onGround"] === true
  const during = (key: string, predicate: (a: number, b: number) => boolean) => actions.some((action, i) => action.keys.includes(key) && predicate(i, i + 1))
  const levels = new Set(states.filter(s => s?.["phase"] === "playing").map(s => s?.["level"]).filter(l => typeof l === "number" || typeof l === "string"))
  return {
    noBrowserErrors: !errors.length, observationsComplete: !truncated,
    fitsViewport: frames.every(({ viewport: v, surfaces }) => surfaces.every(r => r.x >= -1 && r.y >= -1 && r.x + r.width <= v.width + 1 && r.y + r.height <= v.height + 1)),
    telemetry: states.every(s => s !== null), starts: states.some(s => s?.["phase"] === "playing"),
    moves: during("ArrowRight", (a, b) => states[a]?.["phase"] === "playing" && n(b, "x") - n(a, "x") > 5),
    jumps: during("Space", (a, b) => grounded(a) && n(b, "y") < n(a, "y") - 2 && n(b, "vy") < 0 && frames.slice(b + 1).some((_, j) => grounded(b + 1 + j))),
    pause: actions.some((action, a) => !action.keys.length && states[a]?.["phase"] === "paused" && states[a + 1]?.["phase"] === "paused" && n(a, "x") === n(a + 1, "x") && n(a, "y") === n(a + 1, "y")) && during("Escape", (a, b) => states[a]?.["phase"] === "paused" && states[b]?.["phase"] === "playing"),
    mute: frames.some((f, i) => states[i]?.["muted"] === true && f.observed.rms < 0.0001) && frames.some((f, i) => states[i]?.["muted"] === false && f.observed.rms > 0.0001) && states.at(-1)?.["muted"] === false,
    audioSignal: frames.some(f => f.observed.rms > 0.0001),
    renders: during("ArrowRight", (a, b) => frames[b]!.observed.draws > frames[a]!.observed.draws && frames[b]!.screenshotHash !== frames[a]!.screenshotHash),
    fullPlaythrough: levels.size >= 3 && states.some(s => s?.["phase"] === "won"),
  }
}
// Capture the real destination mix in a parallel silent branch. No fabricated audio.
const probe = `(() => {
  const serial=(value,seen=new Set(),depth=0)=>{
    if(value===null||['string','number','boolean'].includes(typeof value))return value;
    if(typeof value!=='object')return String(value);
    if(seen.has(value))return '[Circular]';
    if(depth>8)return {observationTruncated:true};
    seen.add(value);const out=Array.isArray(value)?[]:{};
    for(const [key,descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))){
      if(!descriptor.enumerable)continue;
      out[key]='value' in descriptor?serial(descriptor.value,seen,depth+1):'[Accessor]';
    }return out;
  };
  for(const level of ['log','info','warn','debug','error','assert','trace','dir','table','group','groupCollapsed','groupEnd','clear']){
    const original=console[level];if(original)console[level]=function(...args){
      try{window.__berryConsole(JSON.stringify({level,args:args.map(a=>serial(a)),timestamp:performance.now()}))}catch{}
      return original.apply(this,args);
    };
  }
  const taps=[];let draws=0;const connect=window.AudioNode&&AudioNode.prototype.connect;
  const prepare=c=>{
    const bus=c.createGain(),analyser=c.createAnalyser(),recorder=c.createScriptProcessor(4096,1,1),silent=c.createGain();
    silent.gain.value=0;analyser.fftSize=2048;
    connect.call(bus,analyser);connect.call(bus,recorder);connect.call(recorder,silent);connect.call(silent,c.destination);
    const t={c,bus,analyser,pcm:[],overflow:false};
    recorder.onaudioprocess=e=>{const b=e.inputBuffer.getChannelData(0),step=c.sampleRate/16000;
      for(let i=0;i<b.length;i+=step){if(t.pcm.length<480000)t.pcm.push(b[Math.floor(i)]);else t.overflow=true}};
    taps.push(t);return t;
  };
  if(connect)AudioNode.prototype.connect=function(...args){const r=connect.apply(this,args);
    if(args[0]===this.context.destination){const t=taps.find(t=>t.c===this.context)||prepare(this.context);connect.call(this,t.bus)}return r};
  for(const T of [window.CanvasRenderingContext2D,window.WebGLRenderingContext,window.WebGL2RenderingContext])if(T)
    for(const name of ['drawImage','fillRect','fill','stroke','fillText','putImageData','drawArrays','drawElements','clear']){
      const fn=T.prototype[name];if(fn)T.prototype[name]=function(...args){draws++;return fn.apply(this,args)}}
  window.__berryObserved=()=>({draws,rms:Math.max(0,...taps.map(t=>{const b=new Float32Array(t.analyser.fftSize);t.analyser.getFloatTimeDomainData(b);return Math.sqrt(b.reduce((s,x)=>s+x*x,0)/b.length)}))});
  window.__berryAudio=()=>{const n=Math.max(0,...taps.map(t=>t.pcm.length)),pcm=new Array(n).fill(0);
    for(const t of taps)for(let i=0;i<t.pcm.length;i++)pcm[i]+=t.pcm[i];
    const truncated=taps.some(t=>t.overflow);for(const t of taps){t.pcm=[];t.overflow=false}return {pcm,truncated}};
})()`
export const wave = (pcm: readonly number[]): Buffer => {
  const data = Buffer.alloc(44 + pcm.length * 2)
  data.write("RIFF"); data.writeUInt32LE(data.length - 8, 4); data.write("WAVEfmt ", 8)
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22)
  data.writeUInt32LE(16000, 24); data.writeUInt32LE(32000, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34)
  data.write("data", 36); data.writeUInt32LE(pcm.length * 2, 40)
  pcm.forEach((s, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), 44 + i * 2))
  return data
}
export type GameBrowser = Readonly<{ artifact: GameArtifact; act(actions: readonly GameAction[], signal?: AbortSignal): Promise<BrowserResult>; close(): Promise<void> }>
type Options = Readonly<{ directory?: string; artifact?: GameArtifact; evidence: string; chromium: string; signal?: AbortSignal }>
export const openGameBrowser = async (options: Options): Promise<GameBrowser> => {
  const artifact = options.artifact ?? gameArtifact(options.directory!)
  if (!artifact.files.has("index.html")) throw new Error("candidate has no index.html")
  const lifetime = new AbortController()
  const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(600_000), ...(options.signal ? [options.signal] : [])])
  signal.throwIfAborted()
  mkdirSync(options.evidence, { recursive: true })
  writeFileSync(join(options.evidence, "artifact.json"), JSON.stringify({ id: artifact.id, files: artifact.manifest }, null, 2))
  const errors: string[] = [], consoleEvents: unknown[] = [], network: unknown[] = []
  let truncated = false, eventBytes = 0
  const record = (kind: "console" | "network", event: unknown) => {
    const line = JSON.stringify({ kind, event })
    eventBytes += line.length
    if (eventBytes > 16_000_000) { truncated = true; return }
    appendFileSync(join(options.evidence, "events.jsonl"), line + "\n")
    const collection = kind === "console" ? consoleEvents : network
    collection.push(event)
  }
  const server = createServer((request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname).slice(1) || "index.html"
      const bytes = artifact.files.get(path)
      response.writeHead(bytes ? 200 : 404, { "Content-Type": mime[extname(path)] ?? "application/octet-stream", "Cache-Control": "no-store" })
      response.end(bytes ?? "Not found")
    } catch { response.writeHead(400); response.end("Bad request") }
  })
  await new Promise<void>((ready, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", ready) })
  const address = server.address()
  if (typeof address !== "object" || address === null) throw new Error("browser server has no port")
  const child = spawn(options.chromium, ["--headless", "--no-sandbox", "--disable-dev-shm-usage", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", "--user-data-dir=" + join(options.evidence, "browser-profile"), "about:blank"], { stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env["PATH"], HOME: options.evidence, LANG: "C.UTF-8" } })
  const closed = new Promise<void>(ready => child.once("close", () => ready()))
  let socket: WebSocket | undefined, closing: Promise<void> | undefined
  const pending = new Map<number, { resolve: (value: Value) => void; reject: (error: Error) => void }>()
  const rejectPending = () => { for (const waiter of pending.values()) waiter.reject(new Error("browser connection closed")); pending.clear() }
  const close = (): Promise<void> => {
    if (closing) return closing
    closing = (async () => {
      rejectPending(); socket?.terminate(); child.kill("SIGTERM")
      const escalation = setTimeout(() => child.kill("SIGKILL"), 2000)
      await closed
      clearTimeout(escalation); server.closeAllConnections()
      await new Promise<void>(ready => server.close(() => ready()))
    })()
    lifetime.abort()
    return closing
  }
  signal.addEventListener("abort", () => { void close() }, { once: true })
  try {
    const endpoint = await new Promise<string>((ready, reject) => {
      let output = ""
      const abort = () => reject(new Error("browser check cancelled"))
      signal.addEventListener("abort", abort, { once: true })
      child.once("error", reject); child.once("exit", () => reject(new Error("browser exited before debugging became available")))
      child.stderr.on("data", (bytes: Buffer) => {
        output = (output + bytes.toString()).slice(-8000)
        const url = /DevTools listening on (ws:\/\/[^\s]+)/.exec(output)?.[1]
        if (url) { signal.removeEventListener("abort", abort); ready(url) }
      })
    })
    socket = new WebSocket(endpoint)
    await new Promise<void>((ready, reject) => { socket!.once("open", ready); socket!.once("error", reject); socket!.once("close", () => reject(new Error("browser connection closed"))) })
    let id = 0, session: string | undefined
    socket.on("message", bytes => {
      const event = parseJson(bytes.toString()) as { id?: number; result?: Value; error?: { message: string }; method?: string; params?: Value }
      if (event.id !== undefined) {
        const waiter = pending.get(event.id); pending.delete(event.id)
        if (event.error) waiter?.reject(new Error(event.error.message)); else waiter?.resolve(event.result ?? {})
      } else {
        if (event.method === "Runtime.bindingCalled" && event.params?.["name"] === "__berryConsole") {
          const payload = String(event.params["payload"])
          try { record("console", parseJson(payload)) } catch { truncated = true }
          if (payload.includes('"observationTruncated":true')) truncated = true
        }
        if (event.method === "Fetch.requestPaused") {
          const request = event.params?.["request"] as Value
          const url = String(request["url"])
          const allowed = url.startsWith("http://127.0.0.1:" + address.port + "/") || url.startsWith("data:") || url.startsWith("blob:")
          if (!allowed && errors.length < 2000) errors.push("Blocked resource outside captured artifact: " + url)
          void send(allowed ? "Fetch.continueRequest" : "Fetch.failRequest", { requestId: event.params?.["requestId"], ...(allowed ? {} : { errorReason: "BlockedByClient" }) }).catch(() => {})
        }
        if (event.method?.startsWith("Network.")) record("network", event)
        if (["Runtime.consoleAPICalled", "Log.entryAdded", "Runtime.exceptionThrown"].includes(event.method ?? "")) record("console", event)
        if (event.method === "Runtime.exceptionThrown" || (event.method === "Runtime.consoleAPICalled" && ["error", "assert"].includes(String(event.params?.["type"]))) || event.method === "Network.loadingFailed") {
          if (errors.length < 2000) errors.push(JSON.stringify(event)); else truncated = true
        }
        if (event.method === "Network.responseReceived") {
          const response = event.params?.["response"] as Value | undefined
          if (Number(response?.["status"]) >= 400 && !String(response?.["url"]).endsWith("/favicon.ico")) {
            if (errors.length < 2000) errors.push("HTTP " + response?.["status"] + ": " + response?.["url"]); else truncated = true
          }
        }
      }
    })
    socket.on("close", rejectPending); socket.on("error", rejectPending)
    const send = (method: string, params: Value = {}): Promise<Value> => {
      signal.throwIfAborted()
      const next = ++id
      return new Promise((resolve, reject) => { pending.set(next, { resolve, reject }); socket!.send(JSON.stringify({ id: next, method, params, ...(session ? { sessionId: session } : {}) })) })
    }
    const target = await send("Target.createTarget", { url: "about:blank" })
    session = (await send("Target.attachToTarget", { targetId: target["targetId"], flatten: true }))["sessionId"] as string
    for (const domain of ["Page", "Runtime", "Network", "Log", "Accessibility"]) await send(domain + ".enable")
    await send("Runtime.addBinding", { name: "__berryConsole" })
    await send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] })
    await send("Emulation.setDeviceMetricsOverride", { width: 960, height: 640, deviceScaleFactor: 1, mobile: false })
    await send("Page.addScriptToEvaluateOnNewDocument", { source: probe })
    await send("Page.navigate", { url: "http://127.0.0.1:" + address.port + "/" })
    await delay(500, undefined, { signal })
    const evaluate = async (expression: string): Promise<unknown> => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true })
      if (result["exceptionDetails"]) throw new Error("browser evaluation failed: " + JSON.stringify(result["exceptionDetails"]))
      return (result["result"] as Value)["value"]
    }
    const frames: BrowserFrame[] = [], actions: GameAction[] = [], audio: string[] = []
    const snapshot = async () => {
      const raw = await evaluate(`({state:typeof window.__gameState==='function'?window.__gameState():null,observed:window.__berryObserved(),title:document.title,timestamp:performance.now(),viewport:{width:innerWidth,height:innerHeight},dom:document.documentElement.outerHTML.slice(0,512000),domTruncated:document.documentElement.outerHTML.length>512000,surfaces:[...document.querySelectorAll('canvas')].filter(c=>getComputedStyle(c).display!=='none'&&getComputedStyle(c).visibility!=='hidden').map(c=>{const r=c.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}}).filter(r=>r.width>0&&r.height>0)})`) as Omit<BrowserFrame, "accessibility" | "screenshot" | "screenshotHash"> & { domTruncated: boolean }
      const accessibility = await send("Accessibility.getFullAXTree")
      const shot = await send("Page.captureScreenshot", { format: "png" })
      const png = Buffer.from(shot["data"] as string, "base64"), screenshot = join(options.evidence, "frame-" + frames.length + ".png")
      writeFileSync(screenshot, png)
      truncated ||= raw.domTruncated
      frames.push({ ...raw, accessibility, screenshot, screenshotHash: createHash("sha256").update(png).digest("hex") })
    }
    await snapshot()
    let busy = false, observations = 0
    return { artifact, close, act: async (supplied, caller) => {
      if (busy) throw new Error("browser session already has an active observation")
      if (++observations > 64) throw new Error("browser session reached 64 observations")
      const batch = gameActions(supplied)
      if (actions.length + batch.length > 500) throw new Error("browser session reached 500 actions")
      const operation = AbortSignal.any([signal, AbortSignal.timeout(30_000 + batch.reduce((n, a) => n + a.ms, 0)), ...(caller ? [caller] : [])])
      operation.throwIfAborted()
      const abort = () => { void close() }
      operation.addEventListener("abort", abort, { once: true }); busy = true
      try {
        // Preserve a before-state for time elapsed while the model was thinking.
        if (observations > 1) { actions.push({ keys: [], ms: 0 }); await snapshot() }
        for (const action of batch) {
          for (const code of action.keys) await send("Input.dispatchKeyEvent", { type: "keyDown", code, key: code === "Space" ? " " : code === "KeyM" ? "m" : code === "KeyR" ? "r" : code, windowsVirtualKeyCode: keys[code], nativeVirtualKeyCode: keys[code] })
          await delay(action.ms, undefined, { signal: operation })
          for (const code of action.keys) await send("Input.dispatchKeyEvent", { type: "keyUp", code, key: code === "Space" ? " " : code === "KeyM" ? "m" : code === "KeyR" ? "r" : code, windowsVirtualKeyCode: keys[code], nativeVirtualKeyCode: keys[code] })
          actions.push(action); await snapshot()
        }
        const captured = await evaluate("window.__berryAudio()") as { pcm: number[]; truncated: boolean }
        truncated ||= captured.truncated
        if (captured.pcm.length) { const path = join(options.evidence, "audio-" + observations + ".wav"); writeFileSync(path, wave(captured.pcm)); audio.push(path) }
        const checks = browserChecks(frames, actions, errors, truncated)
        const result: BrowserResult = { ok: Object.entries(checks).every(([key, value]) => key === "fullPlaythrough" || value), artifact: artifact.id, checks, errors: [...errors], console: [...consoleEvents], network: [...network], frames: [...frames], actions: [...actions], screenshots: frames.map(f => f.screenshot), audio: [...audio], truncated, evidence: options.evidence }
        writeFileSync(join(options.evidence, "observation-" + observations + ".json"), JSON.stringify(result, null, 2))
        writeFileSync(join(options.evidence, "browser.json"), JSON.stringify(result, null, 2))
        return result
      } finally { busy = false; operation.removeEventListener("abort", abort) }
    } }
  } catch (error) { await close(); throw error }
}
export const checkGameBrowser = async (options: Options & Readonly<{ actions?: readonly GameAction[] }>): Promise<BrowserResult> => {
  const browser = await openGameBrowser(options)
  try { return await browser.act(options.actions ?? smokeActions, options.signal) } finally { await browser.close() }
}

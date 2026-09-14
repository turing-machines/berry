import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve, join } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { parseJson } from "../utils/parse-json.cjs"
import { MachineClient } from "./client.ts"

/** A diagnostic export of existing doors, not another history or a debug auth bypass. */
export async function exportTrace(client: MachineClient, directory: string): Promise<{ events: number; blocks: number; stable: boolean; truncated: boolean }> {
  mkdirSync(directory, { mode: 0o700 })
  const save = (name: string, value: unknown): number => {
    const bytes = JSON.stringify(value, null, 2) + "\n"
    writeFileSync(join(directory, name), bytes, { mode: 0o600, flag: "wx" })
    return Buffer.byteLength(bytes)
  }
  const trace = await client.trace()
  save("trace.json", trace)
  const context = await client.compile()
  save("context.json", context)
  save("browsers.json", await client.inspect("/browsers"))
  const after = await client.state()
  save("state.json", after)
  const addresses = new Set<string>()
  const collect = (value: unknown): void => {
    if (typeof value === "string" && /^(sha256:)?[a-f0-9]{64}$/.test(value)) addresses.add(value.replace(/^sha256:/, ""))
    else if (Array.isArray(value)) value.forEach(collect)
    else if (value && typeof value === "object") Object.values(value).forEach(collect)
  }
  collect(trace)
  collect(context)
  mkdirSync(join(directory, "blocks"), { mode: 0o700 })
  let blocks = 0, bytes = 0
  for (const address of addresses) {
    if (blocks >= 4096 || bytes >= 64 * 1024 * 1024) break
    const block = await client.inspect(`/memory?address=${address}`)
    if (bytes + Buffer.byteLength(JSON.stringify(block, null, 2)) + 1 > 64 * 1024 * 1024) break
    bytes += save(`blocks/${address}.json`, block)
    blocks++
    // Follow immutable edges as well: a message envelope or Content container
    // can name the task/result absent from the event's immediate fields.
    collect((block as { edges?: unknown }).edges)
  }
  const summary = { events: trace.events.length, blocks, stable: trace.head === after.head && !trace.busy && !after.busy, truncated: blocks < addresses.size }
  save("summary.json", { ...summary, head: trace.head, observedHead: after.head, capturedAt: new Date().toISOString() })
  return summary
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { server: { type: "string", default: "http://127.0.0.1:8787" }, out: { type: "string" }, "auth-file": { type: "string" }, help: { type: "boolean" } } })
  if (values.help) { console.log("npm run trace -- --server URL --out NEW_DIRECTORY [--auth-file PRIVATE_EMAIL_PASSWORD_JSON]\nExisting sessions: BERRY_TRACE_COOKIE. Exports contain private conversation and capability data."); return }
  const url = new URL(values.server!)
  if (url.username || url.password || !["http:", "https:"].includes(url.protocol) || url.pathname !== "/" || url.search || url.hash) throw new Error("Pass a server origin without credentials or path")
  if (url.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error("Remote diagnostics require HTTPS")
  let cookie = process.env.BERRY_TRACE_COOKIE ?? "", ownSession = false
  const auth = async (path: string, body: unknown): Promise<Response> => {
    const response = await fetch(`${url.origin}/api/auth/${path}`, { method: "POST", headers: { "content-type": "application/json", origin: url.origin, cookie }, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(30_000) })
    await response.body?.cancel()
    if (!response.ok) throw new Error(`Diagnostic authentication: HTTP ${response.status}`)
    return response
  }
  try {
    if (values["auth-file"]) {
      if (cookie) throw new Error("Choose an existing cookie or an auth file")
      const response = await auth("sign-in/email", parseJson(readFileSync(values["auth-file"], "utf8")))
      cookie = response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ")
      if (!cookie) throw new Error("Diagnostic sign-in returned no session")
      ownSession = true
    }
    const directory = resolve(values.out ?? `trace-${Date.now()}`)
    const summary = await exportTrace(new MachineClient(url.origin, cookie ? { cookie } : {}), directory)
    console.log(JSON.stringify({ directory, ...summary }))
  } finally { if (ownSession) await auth("sign-out", {}) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main().catch(error => { console.error(error instanceof Error ? error.message : "Trace export failed"); process.exitCode = 1 })
}

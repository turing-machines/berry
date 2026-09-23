import { stdin, stdout, stderr } from "node:process"
import { fileURLToPath } from "node:url"
import { join, resolve } from "node:path"
import { Environment } from "../utils/env.ts"
import { Redactor } from "../utils/redact.ts"
import { Secrets } from "../world/secrets.ts"
import { composedSecretStore } from "../composition/secret-store.ts"

const USAGE = `npm run secret -- list
npm run secret -- put NAME --use <where> [--use <where>…]   (the value is read from stdin or typed hidden, never from the command line)
npm run secret -- forget NAME
<where> is an https origin (https://api.github.com), mcp:<server>, or exec. The store is the one BERRY_SECRETS names for BERRY_DIR.`

/** A value typed at a terminal, never echoed; piped, the whole of stdin. */
const value = async (): Promise<string> => {
  if (!stdin.isTTY) { let text = ""; for await (const chunk of stdin) text += String(chunk); return text }
  stderr.write("value (hidden): ")
  stdin.setRawMode(true)
  let text = ""
  try {
    for await (const chunk of stdin) {
      for (const char of String(chunk)) {
        if (char === "\r" || char === "\n") { stderr.write("\n"); return text }
        if (char === "\u0003") throw new Error("cancelled")
        if (char === "\u007f") text = text.slice(0, -1)
        else text += char
      }
    }
  } finally { stdin.setRawMode(false); stdin.pause() }
  return text
}

async function main(argv: readonly string[]): Promise<void> {
  const environment = new Environment(process.env)
  environment.load(fileURLToPath(new URL("../../.env", import.meta.url)))
  const root = join(import.meta.dirname, "..")
  const store = composedSecretStore(environment, resolve(environment.get("BERRY_DIR") ?? join(root, ".berry")), environment.get("BERRY_MACHINE_ID") ?? "local")
  const secrets = new Secrets(store, Redactor.fromEnvironment({}), () => new Date().toISOString())
  const [command, name, ...rest] = argv
  if (command === "list") {
    for (const entry of await secrets.names()) stdout.write(`${entry.name}\t…${entry.hint}\t${entry.uses.join(" ") || "(no use yet)"}\t${entry.updated}${entry.used === undefined ? "" : `\tused ${entry.used}`}\n`)
    return
  }
  if (command === "put" && name !== undefined) {
    const uses = rest.flatMap((word, at) => word === "--use" && rest[at + 1] !== undefined ? [rest[at + 1]!] : [])
    if (rest.some((word, at) => word !== "--use" && rest[at - 1] !== "--use")) throw new Error(`only --use <where> follows the name; the value is never written on the command line\n${USAGE}`)
    const entry = await secrets.put(name, await value(), uses)
    stdout.write(`${entry.name} stored in ${store.vendor} (…${entry.hint}), usable at ${entry.uses.join(", ") || "no place yet"}\n`)
    return
  }
  if (command === "forget" && name !== undefined) { await secrets.forget(name); stdout.write(`${name} forgotten in ${store.vendor}\n`); return }
  throw new Error(USAGE)
}

main(process.argv.slice(2)).catch((error: unknown) => { stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1 })

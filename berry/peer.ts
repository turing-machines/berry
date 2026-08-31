import { join, resolve } from "node:path"
import { volatileMemory } from "./adapters/volatile-storage.ts"
import { CommandLine } from "./infra/cli.ts"
import { Bundle } from "./memory/bundle.ts"
import { isKeyName, signedDraft } from "./world/sign.ts"
import { peerIdentity, peerMessage, readRoster, writeRoster } from "./world/peer.ts"

const USAGE = `usage:
  node peer.ts id   [--dir <machine dir>]                      print this machine's network name (mints peer.key on first use)
  node peer.ts add  --name <ed25519:…> [--url <http…>] [--note <text>] [--dir <dir>]   know a machine (edits peers.json)
  node peer.ts send --to <name> --input <words> [--url <http…>] [--dir <dir>]          deliver a word to a peer's door`

class PeerCommand {
  readonly #line: CommandLine
  readonly #command: string | undefined

  constructor(args: readonly string[]) {
    this.#command = args[0]
    this.#line = new CommandLine(args.slice(1))
  }

  async run(): Promise<void> {
    const dir = resolve(this.#line.value("--dir") ?? process.env["BERRY_DIR"] ?? join(import.meta.dirname, ".berry"))
    if (this.#command === "id") {
      console.log(peerIdentity(dir).name)
      return
    }
    if (this.#command === "add") {
      const name = this.#line.value("--name")
      if (name === undefined || !isKeyName(name)) this.#line.fail(`add: --name must be a machine's name (ed25519:<64 hex>)\n${USAGE}`)
      const url = this.#line.value("--url")
      const note = this.#line.value("--note")
      const roster = readRoster(dir)
      writeRoster(dir, {
        ...roster,
        [name]: { ...(url === undefined ? {} : { url }), ...(note === undefined ? {} : { note }) },
      })
      console.log(`known: ${name}${url === undefined ? " (no url — it can write here; nothing can be sent there)" : ` at ${url}`}`)
      return
    }
    if (this.#command === "send") {
      const to = this.#line.value("--to")
      const input = this.#line.value("--input")
      if (to === undefined || input === undefined) this.#line.fail(`send: --to and --input are required\n${USAGE}`)
      const url = this.#line.value("--url") ?? readRoster(dir)[to]?.url
      if (url === undefined) this.#line.fail(`send: no url for ${to} — add one (peer.ts add --url) or pass --url`)
      const identity = peerIdentity(dir)
      // the word composes in a volatile memory: the CLI is a sender, not a
      // machine — its record is the receipt it prints
      const memory = volatileMemory()
      const message = memory.append(peerMessage(identity.name, [{ kind: "text", text: input }]))
      const signature = memory.append(signedDraft(identity.sign(message)))
      const bytes = Bundle.export(memory, [signature]).encode()
      const answer = await fetch(`${url.replace(/\/+$/, "")}/peer`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: bytes,
        signal: AbortSignal.timeout(30_000),
      })
      const body = await answer.text()
      if (!answer.ok) this.#line.fail(`the far door refused with HTTP ${answer.status} — ${body.slice(0, 200)}`)
      console.log(body)
      return
    }
    this.#line.fail(USAGE)
  }
}

await new PeerCommand(process.argv.slice(2)).run()

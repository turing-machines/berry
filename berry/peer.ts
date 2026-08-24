import { CommandLine } from "./infra/cli.ts"
import type { Json } from "./memory/codec.ts"
import { Peer } from "./world/peer.ts"

class PeerCommand {
  readonly #line: CommandLine

  constructor(args: readonly string[]) {
    this.#line = new CommandLine(args)
  }

  async run(): Promise<void> {
    const endpoint = this.#line.value("--endpoint")
    const raw = this.#line.value("--message")
    if (endpoint === undefined || raw === undefined) this.#line.fail('usage: node peer.ts --endpoint http://host:port --message \'{"text":"hello"}\'')
    let message: Json
    try {
      message = JSON.parse(raw) as Json
    } catch {
      this.#line.fail("--message must be JSON")
    }
    const result = await new Peer({ remote: endpoint }).invoke({ peer: "remote", message })
    console.log(JSON.stringify(result))
  }
}

await new PeerCommand(process.argv.slice(2)).run()

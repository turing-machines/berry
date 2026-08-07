import { resolve } from 'node:path'

import { OpenRouter } from '../adapters/llm/openrouter.ts'
import { projectText } from '../aci/program.ts'
import { bindingKey, headName } from '../core/block.ts'
import { invariant } from '../core/fault.ts'
import { BerryHttp } from '../server/http.ts'
import { EventLog } from '../server/events.ts'
import { loadSeed } from './seed.ts'
import { fileMachine } from './wiring.ts'

export type ServerConfig = Readonly<{
  data: string
  seed?: string
  workspace?: string
  apiKey: string
  model: string
  host?: string
  port?: number
  token?: string
  corsOrigin?: string
  computer?: boolean
}>

export async function startServer(config: ServerConfig): Promise<Readonly<{
  http: BerryHttp
  root: ReturnType<typeof headName>
  address: Readonly<{ host: string; port: number }>
}>> {
  const host = config.host ?? '127.0.0.1'
  invariant(isLoopback(host) || (config.token !== undefined && config.token.length > 0), 'public_server_requires_token')
  const seed = await loadSeed(config.seed)
  const userTools = config.computer === true
    ? seed.tools
    : seed.tools.filter((tool) => projectText(tool.body).kind === 'llm')
  const events = new EventLog()
  const machine = fileMachine({
    root: resolve(config.data),
    ...(config.workspace === undefined ? {} : { workspace: resolve(config.workspace) }),
    llm: new OpenRouter({ apiKey: config.apiKey }),
    observe: events.observe,
    computer: config.computer === true,
  })
  const heads = await machine.readHeads()
  let root
  if (heads.length === 0) {
    root = await machine.boot({
      llm: { model: { provider: 'openrouter', model: config.model } },
      system: seed.identity,
      prefix: seed.prefix,
      userTools,
    })
  } else {
    root = heads.find((head) => head.name === 'root')?.name ?? heads[0]!.name
    await machine.recover()
    await machine.settled()
    await machine.seedPrefix(root, [
      { key: bindingKey('prefix/berry'), text: seed.identity },
      ...seed.prefix,
    ])
    await machine.seedTools(root, userTools)
  }
  const http = new BerryHttp(machine, events, {
    ...(config.token === undefined ? {} : { token: config.token }),
    ...(config.corsOrigin === undefined ? {} : { corsOrigin: config.corsOrigin }),
  })
  const address = await http.listen(config.port ?? 8787, host)
  return Object.freeze({ http, root, address })
}

function isLoopback(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost'
}

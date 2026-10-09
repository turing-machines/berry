import {resolve, join} from 'node:path'
import {writeFile, readFile} from 'node:fs/promises'
import {buildAssembly, openAssembly, assemblyConfiguration} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {FileStore} from '../adapters/stores/file.ts'
import type {Machine} from '../machine/machine.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {SystemClock} from '../adapters/clock/system.ts'

if (!process.argv[2]) throw new Error('Usage: node scripts/video-studio-inspect.ts <trial-directory> [content-address|job:call-id] [component-id]')
const directory = resolve(process.argv[2]), declaration = await buildAssembly(join(directory, 'assembly.yaml'))
const host = await new HostComponents({workspace: join(directory, 'workspace'), state: join(directory, 'state.sqlite'),
  environment: {PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', LANG: 'C.UTF-8'}}, undefined, assemblyConfiguration(declaration)).open()
let machine: Machine | undefined
try {
  const opened = await openAssembly(new FileStore(join(directory, 'state.sqlite')), declaration, host, {},
    async () => {throw new Error('Read-only trial inspection forbids model network')}, host.code, new Map(), undefined, '20')
  machine = opened.machine
  const invocation = JSON.parse(await readFile(join(directory, 'invocation.json'), 'utf8')) as {id: string}
  const address = process.argv[3]
  const job = address?.startsWith('job:') ? address.slice(4) : undefined
  if (job && !process.argv[4]) throw new Error('Job inspection requires its explicit original component ID')
  const result = job ? (await new ComponentAccess(machine, new SystemClock(), process.argv[4]!, []).state.get('generations', job)).value
    : address ? await machine.value(address) : {view: machine.inspect(invocation.id), usage: await opened.assembly.usage.read()}
  const path = join(directory, job ? 'original-job.json' : address ? 'receipt-' + address.replace(':', '-') + '.json' : 'inspection.json')
  await writeFile(path, JSON.stringify(result, null, 2), {mode: 0o600})
  console.log(JSON.stringify(result, (_key, value) => typeof value === 'string' && value.length > 400 ? `[string: ${value.length} characters]` : value, 2))
} finally {await host.close(); await machine?.close()}

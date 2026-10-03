import { readFileSync, statSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { Api } from '../shared/api.ts'
import { resolve } from 'node:path'
import { buildManifest, localBuildInput } from '../../composition/build.ts'
import { buildAssembly } from '../../composition/assembly.ts'
import { compose } from '../../composition/compose.ts'
import { bundleLimits, importBundle, validateBundleLimits } from '../../machine/memory/bundle.ts'
import type { Json } from '../../machine/memory/value.ts'
import { writeBundle } from './export.ts'
import {acquirePackage, type PackageInput} from '../../composition/package.ts'
import {captureCheckpoint, restoreCheckpoint, checkpointLimits} from '../../composition/checkpoint.ts'
import {stateSecrets} from '../../composition/secrets.ts'

const usage = `Usage: cli <command> [arguments]
  build <berry.yaml> <bundle>              Compile native content locally
  build-assembly <assembly.yaml> <bundle>  Compile machine configuration locally
  pack <file-or-https-url> <bundle>        Capture content into a portable package
  restore <archive> <empty-state>          Restore offline into empty storage
  checkpoint <state> <workspace> <archive> Capture a stopped machine and workspace
  restore-checkpoint <archive> <directory> Restore into an absent directory
  secrets <state-file>                    List credential metadata locally
  secret-set <state-file> <name>           Read {value,uses,hint?} privately from stdin
  secret-remove <state-file> <name>        Remove a stored credential
  info | targets | preparations | installations | instances | unresolved
  admit <file-or-https-url>                Retain content without execution
  prepare <root> --permissions <JSON>      Bind exact resources and grants
  invoke <prepared-root> <export> --request-id <id> [--input <JSON>]
  start --request-id <id> [--input <JSON>]  Invoke the configured machine entry
  inspect <execution> | calls <execution> | wait <execution> [--timeout <ms>]
  read <port> [--after <cursor>] | send <port> --request-id <id> --input <JSON>
  resource <name> [--input <JSON>]         Observe or operate a host resource
  value <address> | resume <execution> | cancel <execution>
  select <id> <version> <content-or-prepared-root|null>
  reconcile <call> <reason>                Record an explicit owner decision
  export <file> [root] [--max-bytes <n>] [--max-values <n>]

Remote commands use BERRY_MACHINE_URL and BERRY_SERVER_TOKEN (or --url).
build discovers Tool contracts from that machine when connected, or from
--catalog @targets.json offline (the output of targets). No work is started.
pack/admit accept --format bundle|skill|agent-plugin, --package <JSON>,
and --integrity sha256:<hex>. Skill releases require package name and version.
JSON arguments may be @file. Invocations return a durable receipt immediately.
Reuse request IDs after lost acknowledgements. Waiting never cancels machine work.`

const abort = new AbortController()
const interrupt = () => abort.abort(new Error('Client interrupted; accepted machine work continues'))
process.once('SIGINT', interrupt)
process.once('SIGTERM', interrupt)
try {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--help') console.log(usage)
  else {
    const options = new Map<string, string>()
    for (let index = 0; index < args.length;) {
      const key = args[index]!
      if (!key.startsWith('--')) { index++; continue }
      const value = args[index + 1]
      if (!value || value.startsWith('--') || options.has(key)) throw new Error(`Missing or duplicate option: ${key}`)
      options.set(key, value)
      args.splice(index, 2)
    }
    const command = args.shift() ?? ''
    const arity: Record<string, readonly number[]> = {build: [2], 'build-assembly': [2], pack: [2], restore: [2], checkpoint: [3], 'restore-checkpoint': [2], secrets: [1], 'secret-set': [2], 'secret-remove': [2], info: [0], targets: [0],
      preparations: [0], installations: [0], instances: [0], unresolved: [0], admit: [1], prepare: [1], invoke: [2], start: [0],
      inspect: [1], calls: [1], wait: [1], read: [1], send: [1], resource: [1], value: [1], resume: [1], cancel: [1], select: [3], reconcile: [2], export: [1, 2]}
    if (!arity[command]?.includes(args.length)) throw new Error(usage)
    const offline = ['build', 'build-assembly', 'pack', 'restore', 'checkpoint', 'restore-checkpoint', 'secrets', 'secret-set', 'secret-remove'].includes(command)
    const allowed = [...(!offline || command === 'build' ? ['--url'] : []),
      ...(command === 'build' ? ['--catalog'] : []),
      ...(['pack', 'admit'].includes(command) ? ['--format', '--package', '--integrity'] : []),
      ...(['export', 'restore'].includes(command) ? ['--max-bytes', '--max-values'] : []),
      ...(['invoke', 'start', 'send'].includes(command) ? ['--request-id', '--input'] : []),
      ...(command === 'resource' ? ['--input'] : []), ...(command === 'read' ? ['--after'] : []),
      ...(command === 'prepare' ? ['--permissions'] : []), ...(command === 'wait' ? ['--timeout'] : [])]
    for (const key of options.keys()) if (!allowed.includes(key)) throw new Error(`Unsupported option for ${command}: ${key}`)
    const allowance = {bytes: Number(options.get('--max-bytes') ?? bundleLimits.bytes), values: Number(options.get('--max-values') ?? bundleLimits.values)}
    validateBundleLimits(allowance)
    const json = (name: string): Json | undefined => {
      const text = options.get(name)
      return text === undefined ? undefined : JSON.parse(text.startsWith('@') ? readFileSync(text.slice(1), 'utf8') : text) as Json
    }
    const requestId = () => {
      const value = options.get('--request-id')
      if (!value) throw new Error('An explicit --request-id is required; retain it for retries')
      return value
    }
    const acquire = async () => {
      const metadata = json('--package'), integrity = options.get('--integrity')
      return acquirePackage(args[0]!, {
        format: (options.get('--format') ?? 'bundle') as PackageInput['format'],
        ...(metadata === undefined ? {} : {package: metadata as unknown as NonNullable<PackageInput['package']>}),
        ...(integrity === undefined ? {} : {integrity}),
      }, abort.signal)
    }
    let result: unknown
    if (command === 'build' || command === 'build-assembly') {
      let external: string[] = []
      let connected: Api | undefined
      if (command === 'build') {
        const url = options.get('--url') ?? process.env.BERRY_MACHINE_URL, token = process.env.BERRY_SERVER_TOKEN
        if (options.has('--url') && !token) throw new Error('Set BERRY_SERVER_TOKEN to use the selected build machine')
        connected = url && token ? new Api({url, token}, fetch) : undefined
        const catalog = options.has('--catalog') ? json('--catalog') : connected ? await connected.targets(abort.signal) : []
        if (!Array.isArray(catalog) || catalog.some(item => !item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string'
          || !('kind' in item) || !['tool', 'step'].includes(String(item.kind)))) throw new Error('Build catalog must contain published targets from the targets command')
        external = catalog.filter(item => 'kind' in item && item.kind === 'tool').map(item => (item as {id: string}).id)
      }
      const bytes = command === 'build' ? await buildManifest(resolve(args[0]!), {...localBuildInput,
        ...(connected ? {content: async (root: string) => {
          const chunks: Uint8Array[] = []
          let size = 0
          for await (const chunk of connected!.export(root, abort.signal, bundleLimits)) {
            size += chunk.byteLength
            if (size > bundleLimits.bytes) throw new Error('Imported bundle exceeds build limit')
            chunks.push(chunk)
          }
          return Buffer.concat(chunks)
        }} : {}),
      }, external, abort.signal) : await buildAssembly(args[0]!)
      await writeBundle(args[1]!, [bytes], abort.signal)
      result = {root: importBundle(bytes).root, file: args[1]}
    } else if (command === 'pack') {
      const bytes = await acquire()
      await writeBundle(args[1]!, [bytes], abort.signal)
      result = {root: importBundle(bytes).root, file: args[1]}
    } else if (['secrets', 'secret-set', 'secret-remove'].includes(command)) {
      const vault = stateSecrets(args[0]!)
      if (command === 'secrets') result = await vault.list()
      else if (command === 'secret-remove') {await vault.remove(args[1]!); result = {name: args[1], removed: true}}
      else {
        if (process.stdin.isTTY) throw new Error('Supply a private JSON document through stdin; credential values must not be command-line arguments')
        const chunks: Buffer[] = []; let size = 0
        for await (const chunk of process.stdin) {
          const bytes = Buffer.from(chunk)
          if ((size += bytes.length) > 65536) throw new Error('Secret input exceeds 64 KiB')
          chunks.push(bytes)
        }
        let entry: {value: string; uses: string[]; hint?: string}
        try {entry = JSON.parse(Buffer.concat(chunks).toString('utf8')) as typeof entry}
        catch {throw new Error('Secret input must be a valid JSON document')}
        if (!entry || typeof entry !== 'object' || Object.keys(entry).some(key => !['value', 'uses', 'hint'].includes(key))) throw new Error('Secret input accepts value, uses and optional hint only')
        await vault.set(args[1]!, entry.value, entry.uses, entry.hint)
        result = {name: args[1], stored: true}
      }
    } else if (command === 'checkpoint') {
      const bytes = await captureCheckpoint(args[0]!, args[1]!, abort.signal)
      await writeBundle(args[2]!, [bytes], abort.signal)
      result = {file: args[2], root: importBundle(bytes, checkpointLimits).root}
    } else if (command === 'restore-checkpoint') {
      if (statSync(args[0]!).size > checkpointLimits.bytes) throw new Error('Checkpoint byte limit exceeded')
      result = await restoreCheckpoint(readFileSync(args[0]!), args[1]!, abort.signal)
    } else if (command === 'restore') {
      if (statSync(args[0]!).size > allowance.bytes) throw new Error('Bundle byte limit exceeded')
      const machine = await compose(args[1]!, [], 1, {bundle: readFileSync(args[0]!), bundleLimits: allowance})
      try { result = {machineId: machine.id, revision: machine.revision} } finally { await machine.close() }
    } else {
      const url = options.get('--url') ?? process.env.BERRY_MACHINE_URL
      const token = process.env.BERRY_SERVER_TOKEN
      if (!url || !token) throw new Error('Set BERRY_MACHINE_URL and BERRY_SERVER_TOKEN to connect to a running machine')
      const api = new Api({url, token}, fetch), signal = abort.signal, id = args[0]!
      switch (command) {
        case 'info': result = await api.info(signal); break
        case 'targets': result = await api.targets(signal); break
        case 'preparations': result = await api.preparations(signal); break
        case 'installations': result = await api.installations(signal); break
        case 'instances': result = await api.instances(signal); break
        case 'unresolved': result = await api.unresolved(signal); break
        case 'admit':
          result = {root: await api.admit(await acquire(), signal)}; break
        case 'prepare': {
          const permissions = json('--permissions')
          if (!Array.isArray(permissions) || permissions.some(value => typeof value !== 'string')) throw new Error('Specify --permissions as a JSON string array')
          result = await api.prepare(id, permissions as string[], signal); break
        }
        case 'invoke': result = {executionId: await api.invoke(id, args[1]!, requestId(), signal, json('--input'))}; break
        case 'start': result = {executionId: await api.start(requestId(), signal, json('--input'))}; break
        case 'inspect': result = await api.inspect(id, signal); break
        case 'calls': result = await api.calls(id, signal); break
        case 'read': result = await api.read(id, Number(options.get('--after') ?? 0), signal); break
        case 'resource': result = await api.resource(id, signal, json('--input')); break
        case 'value': result = await api.value(id, signal); break
        case 'resume': result = {executionId: await api.resume(id, signal)}; break
        case 'cancel': result = await api.cancel(id, signal); break
        case 'reconcile': await api.reconcile(id, args[1]!, signal); result = await api.unresolved(signal); break
        case 'send': {
          const content = json('--input')
          if (content === undefined) throw new Error('send requires --input')
          const messageId = requestId()
          await api.send(id, {id: messageId, content}, signal); result = {port: id, messageId}; break
        }
        case 'select': result = await api.selectInstallation(id, Number(args[1]), args[2] === 'null' ? null : args[2]!, signal); break
        case 'export': await writeBundle(id, api.export(args[1], signal, allowance), signal); result = {file: id}; break
        case 'wait': {
          const timeout = Number(options.get('--timeout') ?? 60_000)
          if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 3_600_000) throw new Error('Wait timeout must be 1–3600000 ms')
          const deadline = Date.now() + timeout
          for (;;) {
            const view = await api.inspect(id, signal)
            if (view.outcome || view.waitingInput || Date.now() >= deadline) { result = view; break }
            await delay(Math.max(1, Math.min(250, deadline - Date.now())), undefined, {signal})
          }
          break
        }
      }
    }
    console.log(JSON.stringify(result, null, 2))
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Machine request failed')
  process.exitCode = 1
} finally {
  process.removeListener('SIGINT', interrupt)
  process.removeListener('SIGTERM', interrupt)
}

import assert from 'node:assert/strict'
import {fork, spawn} from 'node:child_process'
import {get, type IncomingMessage} from 'node:http'
import {once} from 'node:events'
import {cp, mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {join, resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {guardWorkload} from '../scripts/workload.ts'
import {publicationOrigins} from '../deploy/public/environment.ts'

await guardWorkload()
let child: ReturnType<typeof fork> | undefined
let directory: string | undefined
try {
  const {values, positionals} = parseArgs({allowPositionals: true,
    options: {artifact: {type: 'string'}, revision: {type: 'string'}}})
  if (positionals.length > 1 || values.artifact && positionals.length
    || values.revision !== undefined && !/^[a-f0-9]{40}$/.test(values.revision))
    throw new Error('Usage: node docs/check.ts [ORIGIN | --artifact DIRECTORY] [--revision COMMIT]')
  const artifact = values.artifact ? resolve(values.artifact) : fileURLToPath(new URL('./.next/standalone/', import.meta.url))
  let origin = positionals[0]
  if (!origin) {
    // Next writes runtime caches; qualification must preserve its input artifact.
    directory = await mkdtemp(join(tmpdir(), 'berry-docs-check-'))
    await cp(artifact, directory, {recursive: true})
    child = fork(resolve(directory, 'start.mjs'), [], {
      env: {...process.env, PORT: '0', HOSTNAME: '127.0.0.1'}, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    })
    const [ready] = await Promise.race([
      once(child, 'message', {signal: AbortSignal.timeout(45000)}),
      once(child, 'exit').then(() => {throw new Error('Documentation server exited before readiness')}),
    ])
    const url: unknown = ready?.url
    assert.ok(ready?.ready === true && typeof url === 'string' && /^http:\/\/127\.0\.0\.1:[1-9]\d*$/.test(url))
    origin = url
  }
  const args = [resolve(artifact, 'verify.mjs'), origin]
  if (values.revision) args.push(values.revision)
  if (child) args.push('--local-artifact')
  if (child && !values.artifact) {
    const {syncReadmeQuickstart} = await import('./generate.ts')
    await syncReadmeQuickstart()
    const {checkRepositoryLinks} = await import('./repository-links.ts')
    const root = fileURLToPath(new URL('../', import.meta.url))
    for (const link of await checkRepositoryLinks(root)) args.push('--source-link', link)
  }
  const verification = spawn(process.execPath, args,
    {stdio: 'inherit', timeout: 600000, killSignal: 'SIGKILL'})
  const [code] = await once(verification, 'exit')
  assert.equal(code, 0, 'Packaged documentation verification failed')
  if (child) {
    const {documentationOrigin, repositoryOrigin} = await fetch(new URL('/publication.json', origin),
      {signal: AbortSignal.timeout(10000)}).then(response => response.json())
    if (process.env.BERRY_PUBLIC_ENVIRONMENT || process.env.BERRY_DOCUMENTATION_ORIGIN) {
      const expected = publicationOrigins(process.env, origin)
      assert.equal(documentationOrigin, expected.documentationOrigin)
      assert.equal(repositoryOrigin, expected.repositoryOrigin)
    }
    const headers = {host: 'docs.example.test:8443', 'x-forwarded-proto': 'https'}
    for (const [path, target] of [['/sitemap.xml', '/quickstart'], ['/robots.txt', '/sitemap.xml']] as const) {
      // Fetch cannot override Host; use HTTP to exercise the actual proxy headers.
      const response = await new Promise<IncomingMessage>((resolve, reject) =>
        get(new URL(path, origin), {headers, signal: AbortSignal.timeout(10000)}, resolve).once('error', reject))
      assert.equal(response.statusCode, 200)
      assert.ok(Buffer.concat(await Array.fromAsync(response)).toString().includes(documentationOrigin + target))
    }
  }
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    const timer = setTimeout(() => child!.kill('SIGKILL'), 15000)
    try {await exited} finally {clearTimeout(timer)}
  }
  if (directory) await rm(directory, {recursive: true, force: true})
}

import assert from 'node:assert/strict'
import {createHash, X509Certificate} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {createServer} from 'node:tls'
import {once} from 'node:events'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import type {Socket} from 'node:net'
import {nativeIce} from '../../components/webrtc/ice.ts'
import type {ComponentHost} from '../../components/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import type {DesktopSession} from '../windows/session.ts'

export default async function run(session: DesktopSession, input: {
  sdk: string; binary: string; sha256: string; endpoint: string; wrongHostnameEndpoint: string
  expectedRelayAddress: string; certificate: string; key: string
}) {
  assert.equal(process.platform, 'win32')
  assert.equal(process.arch, 'x64')
  const binary = resolve(input.binary), sdk = resolve(input.sdk)
  assert.equal(createHash('sha256').update(await readFile(binary)).digest('hex'), input.sha256)
  await session.evidence.json('candidate', {...input, binary, sdk, host: process.platform, architecture: process.arch, node: process.version})
  const cert = await readFile(input.certificate), key = await readFile(input.key)
  await session.evidence.json('untrusted-certificate', {sha256: new X509Certificate(cert).fingerprint256})
  const sockets = new Set<Socket>(), observations = {connections: 0, secure: 0, applicationBytes: 0, errors: [] as string[]}
  const server = createServer({key, cert}, socket => {
    observations.secure++; socket.on('data', bytes => {observations.applicationBytes += bytes.length}); socket.resume()
  })
  server.on('connection', socket => {observations.connections++; sockets.add(socket); socket.on('close', () => sockets.delete(socket))})
  server.on('tlsClientError', error => {
    if (observations.errors.length < 32) observations.errors.push((error as NodeJS.ErrnoException).code ?? error.name)
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  try {
    const urls = {trusted: input.endpoint, hostname: input.wrongHostnameEndpoint,
      untrusted: `turns:127.0.0.1:${(server.address() as {port: number}).port}?transport=tcp`}
    for (const [name, url] of Object.entries(urls)) {
      session.signal.throwIfAborted()
      const {iceServers} = await nativeIce({clock: new SystemClock(), secrets: {use: async (reference: string, destination: string) => {
        assert.equal(reference, 'issuer'); assert.equal(destination, 'webrtc-issuer:tls-evaluation')
        return {value: session.credential('BERRY_TURN_TEST_ISSUER'), version: 'isolated-native-tls-windows'}
      }}} as ComponentHost, 'tls-evaluation', [{url, issuer: 'issuer'}], 30, session.signal)
      const fixture = fileURLToPath(new URL('../fixtures/native-tls.ts', import.meta.url))
      const environment = Object.fromEntries(['SystemRoot', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP']
        .flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
      // The enclosing DesktopSession Job Object owns this bounded native child.
      // execFile joins termination and preserves diagnostics on timeout/failure.
      const execution = promisify(execFile)(process.execPath, [fixture], {cwd: session.workspace,
        env: environment, windowsHide: true, encoding: 'utf8', maxBuffer: 1048576, timeout: 20000, signal: session.signal})
      execution.child.stdin!.end(JSON.stringify({sdk, binary, sha256: input.sha256, iceServers}))
      const result = await execution.then(value => ({...value, code: 0, signal: null, killed: false}), error => ({
        stdout: error.stdout ?? '', stderr: error.stderr ?? '', code: error.code ?? null, signal: error.signal ?? null, killed: error.killed ?? false,
      }))
      await session.evidence.json(name + '/invocation', {command: process.execPath, args: [fixture], timeoutMs: 20000})
      await session.evidence.text(name + '/stdout', result.stdout)
      await session.evidence.text(name + '/stderr', result.stderr)
      await session.evidence.json(name + '/exit', {code: result.code, signal: result.signal, killed: result.killed})
      assert.equal(result.code, 0, 'The original native process must close and exit without forced termination')
    }
  } finally {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await session.evidence.json('untrusted-listener', observations)
  }
}

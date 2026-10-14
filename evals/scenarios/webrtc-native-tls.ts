import assert from 'node:assert/strict'
import {createHash, X509Certificate} from 'node:crypto'
import {readFile, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createServer} from 'node:tls'
import {once} from 'node:events'
import {spawnSync} from 'node:child_process'
import type {Socket} from 'node:net'
import {isIPv4} from 'node:net'
import {lookup} from 'node:dns/promises'
import {scenario} from '../scenario.ts'
import {ProcessDriver} from '../drivers/process.ts'
import {iceEndpoint, nativeIce} from '../../components/webrtc/ice.ts'
import type {ComponentHost} from '../../components/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'

export default scenario({id: 'webrtc-native-tls', version: '1', boundary: 'contract', modelMode: 'none',
  timeoutMs: 90000, evidenceBytes: 4194304,
  description: 'The exact native candidate allocates through public TURN TLS, refuses a wrong hostname on that same relay, and rejects an isolated untrusted TLS server before application data. This is a dependency trust witness, not media or Windows product acceptance.',
  async run(context) {
    const {sdk, binary, sha256, endpoint, wrongHostnameEndpoint, expectedRelayAddress} = context.input
    assert.ok(typeof sdk === 'string' && typeof binary === 'string' && typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256))
    assert.ok(typeof endpoint === 'string' && iceEndpoint(endpoint) && endpoint.startsWith('turns:') && endpoint.endsWith('?transport=tcp'))
    assert.ok(typeof wrongHostnameEndpoint === 'string' && iceEndpoint(wrongHostnameEndpoint)
      && wrongHostnameEndpoint.startsWith('turns:') && wrongHostnameEndpoint.endsWith('?transport=tcp'))
    assert.equal(typeof expectedRelayAddress, 'string')
    assert.ok(isIPv4(expectedRelayAddress as string))
    const trustedURL = new URL(endpoint.replace(/^turns:/, 'https://'))
    assert.equal(wrongHostnameEndpoint, `turns:${expectedRelayAddress}:${trustedURL.port || '5349'}?transport=tcp`,
      'The hostname refusal must reach the same public listener by its IP address')
    assert.ok((await lookup(trustedURL.hostname, {all: true, family: 4})).some(value => value.address === expectedRelayAddress),
      'The trusted hostname must resolve to the selected listener address')
    const issuer = process.env.BERRY_TURN_TEST_ISSUER
    assert.ok(issuer && issuer.length >= 32 && issuer.length <= 4096, 'Supply the staging issuer only through the protected evaluator environment')
    assert.equal(createHash('sha256').update(await readFile(binary)).digest('hex'), sha256)
    await context.evidence.json('candidate', {sdk, binary, sha256, endpoint, wrongHostnameEndpoint, expectedRelayAddress,
      host: process.platform, architecture: process.arch, node: process.version})
    const certificate = join(context.workspace, 'untrusted.pem'), key = join(context.workspace, 'untrusted.key')
    const configuration = join(context.workspace, 'openssl.cnf')
    await writeFile(configuration, '[req]\nprompt=no\ndistinguished_name=dn\n[dn]\nCN=localhost\n[extensions]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n', {flag: 'wx'})
    const generated = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=localhost', '-config', configuration, '-extensions', 'extensions', '-keyout', key, '-out', certificate],
    {timeout: 15000, maxBuffer: 65536, stdio: 'pipe'})
    assert.equal(generated.status, 0, 'The controlled TLS certificate must be generated before testing native refusal')
    const cert = await readFile(certificate), privateKey = await readFile(key)
    await context.evidence.json('untrusted-certificate', {sha256: new X509Certificate(cert).fingerprint256})
    const sockets = new Set<Socket>(), observations = {connections: 0, secure: 0, applicationBytes: 0, errors: [] as string[]}
    const server = createServer({key: privateKey, cert}, socket => {
      observations.secure++; socket.on('data', bytes => {observations.applicationBytes += bytes.length}); socket.resume()
    })
    server.on('connection', socket => {observations.connections++; sockets.add(socket); socket.on('close', () => sockets.delete(socket))})
    server.on('tlsClientError', error => {if (observations.errors.length < 32) observations.errors.push((error as NodeJS.ErrnoException).code ?? error.name)})
    server.listen(0, '127.0.0.1'); await once(server, 'listening')
    context.defer('untrusted-listener', async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    })
    context.collect('untrusted-listener', () => context.evidence.json('untrusted-listener', observations))
    const urls = {trusted: endpoint, hostname: wrongHostnameEndpoint,
      untrusted: `turns:127.0.0.1:${(server.address() as {port: number}).port}?transport=tcp`}
    for (const [name, url] of Object.entries(urls)) {
      const {iceServers} = await nativeIce({clock: new SystemClock(), secrets: {use: async (reference: string, destination: string) => {
        assert.equal(reference, 'issuer'); assert.equal(destination, 'webrtc-issuer:tls-evaluation')
        return {value: issuer, version: 'isolated-native-tls'}
      }}} as ComponentHost, 'tls-evaluation', [{url, issuer: 'issuer'}], 30, context.signal)
      const environment = {...process.env}
      delete environment.BERRY_TURN_TEST_ISSUER
      const child = await ProcessDriver.start(context, name, process.execPath,
        [fileURLToPath(new URL('../fixtures/native-tls.ts', import.meta.url))], 1048576, false, environment)
      child.child.stdin.end(JSON.stringify({sdk: resolve(sdk), binary: resolve(binary), sha256, iceServers}))
      const result = await child.wait(context.signal)
      assert.equal(result.code, 0, 'The original native process must close and exit without forced termination')
    }
  },
  graders: [{id: 'native-trust', version: '1', required: true, async assess(evidence) {
    const candidate = await evidence.json<any>('candidate')
    const read = async (name: string) => JSON.parse(Buffer.from(await evidence.bytes(name + '/stdout')).toString())
    const [trusted, hostname, untrusted, listener] = await Promise.all([
      read('trusted'), read('hostname'), read('untrusted'), evidence.json<any>('untrusted-listener'),
    ])
    const exits = await Promise.all(['trusted', 'hostname', 'untrusted'].map(name => evidence.json<any>(name + '/exit')))
    const closed = [trusted, hostname, untrusted].every(value => value.closed && value.offerCreated && !value.overflow
      && value.sha256 === candidate.sha256 && value.loaded.length === 1 && value.loaded[0] === candidate.binary)
    const positive = !trusted.noCandidates && trusted.candidates.some((value: any) => value.type === 'relay'
      && value.address === candidate.expectedRelayAddress && value.relayProtocol === 'tls')
    const refused = [hostname, untrusted].every(value => value.noCandidates && value.candidates.length === 0 && value.events.length > 0)
    const tlsRefused = listener.connections > 0 && listener.secure === 0 && listener.applicationBytes === 0
      && listener.errors.some((code: string) => /UNKNOWN_CA|CERTIFICATE_UNKNOWN/.test(code))
    return {status: exits.every(value => value.code === 0 && !value.signal) && closed && positive && refused && tlsRefused ? 'pass' : 'fail',
      explanation: 'The exact native binary must allocate a public relay over TLS and close all original peers. The wrong hostname must produce no candidate. The isolated self-signed peer must observe the client certificate alert before TLS completion or TURN data. This does not qualify RTP, sustained WAN, physical IO, Windows loading or desktop integration.',
      evidence: ['candidate', 'trusted/stdout', 'trusted/exit', 'hostname/stdout', 'hostname/exit', 'untrusted/stdout', 'untrusted/exit', 'untrusted-listener', 'untrusted-certificate']}
  }}],
})

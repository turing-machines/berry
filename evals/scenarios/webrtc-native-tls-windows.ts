import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {lookup} from 'node:dns/promises'
import {isIPv4} from 'node:net'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {windowsPath} from '../windows/platform.ts'
import {iceEndpoint} from '../../components/webrtc/ice.ts'

export default scenario({id: 'webrtc-native-tls-windows', version: '1', boundary: 'desktop', modelMode: 'none',
  timeoutMs: 150000, evidenceBytes: 8388608,
  description: 'An exact candidate loads in the isolated Windows runtime and uses authenticated native TURN TLS while refusing a wrong hostname and an untrusted chain. No microphone or model use.',
  async run(context) {
    const {sdk, binary, sha256, endpoint, wrongHostnameEndpoint, expectedRelayAddress} = context.input
    assert.ok(typeof sdk === 'string' && typeof binary === 'string' && typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256))
    assert.ok(typeof endpoint === 'string' && iceEndpoint(endpoint) && endpoint.startsWith('turns:') && endpoint.endsWith('?transport=tcp'))
    assert.ok(typeof expectedRelayAddress === 'string' && isIPv4(expectedRelayAddress))
    const url = new URL(endpoint.replace(/^turns:/, 'https://'))
    assert.equal(wrongHostnameEndpoint, `turns:${expectedRelayAddress}:${url.port || '5349'}?transport=tcp`)
    assert.ok((await lookup(url.hostname, {all: true, family: 4})).some(value => value.address === expectedRelayAddress))
    const issuer = process.env.BERRY_TURN_TEST_ISSUER
    assert.ok(issuer && issuer.length >= 32 && issuer.length <= 4096, 'Supply the issuer through the protected evaluator environment')
    const certificate = join(context.workspace, 'untrusted.pem'), key = join(context.workspace, 'untrusted.key')
    const generated = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', key, '-out', certificate],
    {timeout: 15000, maxBuffer: 65536, stdio: 'pipe'})
    assert.equal(generated.status, 0)
    const desktop = await DesktopDriver.open(context, {credentials: ['BERRY_TURN_TEST_ISSUER']})
    await desktop.run('evals/journeys/native-tls.ts', {sdk: windowsPath(sdk), binary: windowsPath(binary), sha256,
      endpoint, wrongHostnameEndpoint, expectedRelayAddress, certificate: windowsPath(certificate), key: windowsPath(key)})
  },
  graders: [{id: 'windows-native-trust', version: '2', required: true, async assess(evidence) {
    const candidate = await evidence.json<any>('desktop/candidate')
    assert.equal(candidate.host, 'win32'); assert.equal(candidate.architecture, 'x64')
    const read = async (name: string) => JSON.parse(Buffer.from(await evidence.bytes('desktop/' + name + '/stdout')).toString())
    const [trusted, hostname, untrusted, listener] = await Promise.all([
      read('trusted'), read('hostname'), read('untrusted'), evidence.json<any>('desktop/untrusted-listener'),
    ])
    for (const name of ['trusted', 'hostname', 'untrusted']) {
      const exit = await evidence.json<any>('desktop/' + name + '/exit')
      assert.equal(exit.code, 0); assert.equal(exit.signal, null); assert.equal(exit.killed, false)
    }
    for (const value of [trusted, hostname, untrusted]) {
      assert.equal(value.sha256, candidate.sha256); assert.deepEqual(value.loaded, [candidate.binary])
      assert.ok(value.closed && value.offerCreated && !value.overflow)
      assert.equal(value.sender.find((codec: any) => codec.mimeType === 'audio/opus').clockRate, 48000)
      assert.ok(value.sender.every((codec: any) => Number.isSafeInteger(codec.clockRate) && codec.clockRate > 0))
    }
    const positive = !trusted.noCandidates && trusted.candidates.some((value: any) => value.type === 'relay'
      && value.address === candidate.expectedRelayAddress && value.relayProtocol === 'tls')
    const negative = [hostname, untrusted].every(value => value.noCandidates && value.candidates.length === 0 && value.events.length > 0)
    const untrustedRefused = listener.connections > 0 && listener.secure === 0 && listener.applicationBytes === 0
      && listener.errors.some((code: string) => /UNKNOWN_CA|CERTIFICATE_UNKNOWN/.test(code))
    return {status: positive && negative && untrustedRefused ? 'pass' : 'fail', explanation: 'The exact Windows candidate must report valid first-call audio codecs, allocate the selected public relay through TLS and refuse both invalid trust cases. All original native children must close and exit. This does not qualify packaged media, playout, physical devices or sustained WAN.',
      evidence: ['desktop/candidate', 'desktop/trusted/stdout', 'desktop/trusted/exit', 'desktop/hostname/stdout', 'desktop/hostname/exit', 'desktop/untrusted/stdout', 'desktop/untrusted/exit', 'desktop/untrusted-listener', 'desktop/untrusted-certificate']}
  }}],
})

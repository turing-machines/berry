import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {bridgeDirectory, bridgeIdentity, bridgeEntry} from '../adapters/acp/bridges/release.ts'
import {correctedSource} from '../scripts/acp-bridges.ts'
import {harnessProfiles} from '../adapters/acp/profiles.ts'

test("each profile has one shipped connector: Claude's is the exact reviewed correction of its upstream release", async () => {
  const claude = harnessProfiles.find(profile => profile.id === 'claude')!, codex = harnessProfiles.find(profile => profile.id === 'codex')!
  const fixed = bridgeEntry(claude)!, codexEntry = bridgeEntry(codex)!
  assert.notEqual(bridgeIdentity(fixed), bridgeIdentity(codexEntry))
  const source = await readFile(join(bridgeDirectory, 'node_modules', claude.bridge!.package, 'dist/acp-agent.js'), 'utf8')
  assert.equal(source.split('.probeCliAuthStatus()').length - 1, 2)
  assert.doesNotMatch(correctedSource(source), /\.probeCliAuthStatus\(\)/)
  const shipped = await readFile(fixed, 'utf8')
  assert.ok(shipped.includes('probeCliAuthStatus'))
  assert.doesNotMatch(shipped, /\.probeCliAuthStatus\(\)/)
  assert.throws(() => correctedSource(source + '\n'), /exact reviewed upstream/)
})

test('unchanged Claude initialization and rejected prompt start the two controlled credential probes', {skip: process.platform === 'win32', timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-acp-auth-release-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const executable = join(directory, 'claude'), record = join(directory, 'calls.jsonl'), script = join(directory, 'probe.mjs')
  await writeFile(executable, '#!' + process.execPath + '\n' + `import {appendFileSync} from 'node:fs';
    appendFileSync(${JSON.stringify(record)}, JSON.stringify(process.argv.slice(2)) + '\\n');
    console.log(JSON.stringify({loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max'}));`, {mode: 0o700})
  await writeFile(script, `const {ClaudeAcpAgent} = await import(process.argv[2]);
    const agent = new ClaudeAcpAgent({extNotification: async () => {}, sessionUpdate: async () => {}}, {log() {}, error() {}, warn() {}});
    await agent.initialize({protocolVersion: 1, clientCapabilities: {}});
    if (agent.cliAuthProbe) await agent.cliAuthProbe;
    agent.sessions.test = {queryClosed: true};
    try {await agent.prompt({sessionId: 'test', prompt: [{type: 'text', text: 'Never dispatched'}]});}
    catch (error) {if (!String(error.message).includes('ended')) throw error;}
    if (agent.cliAuthProbe) await agent.cliAuthProbe;`)
  const profile = harnessProfiles.find(profile => profile.id === 'claude')!
  const source = join(bridgeDirectory, 'node_modules', profile.bridge!.package, 'dist/acp-agent.js')
  await promisify(execFile)(process.execPath, [script, pathToFileURL(source).href], {
    env: {PATH: dirname(process.execPath), HOME: directory, CLAUDE_CONFIG_DIR: directory, CLAUDE_CODE_EXECUTABLE: executable}, timeout: 10000,
  })
  const lines = (await readFile(record, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(lines, [['auth', 'status', '--json'], ['auth', 'status', '--json']])
})

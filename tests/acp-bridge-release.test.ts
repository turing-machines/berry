import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {bridgeIdentity, bridgeEntry, correctedSource} from '../components/acp/bridges/release.ts'
import {ClaudeCodeProfile, CodexProfile} from '../components/acp/profiles.ts'

test("each profile has one shipped connector: Claude's is the exact reviewed correction of its upstream release", async () => {
  const claude = new ClaudeCodeProfile(), codex = new CodexProfile()
  assert.notEqual(bridgeIdentity(claude), bridgeIdentity(codex))
  const fixed = bridgeEntry(claude)!, upstream = join(dirname(dirname(fixed)), 'dist', 'index.js')
  assert.notEqual(upstream, fixed)
  assert.equal(bridgeEntry(codex), join(dirname(dirname(bridgeEntry(codex)!)), 'dist', 'index.js'))
  const source = await readFile(join(dirname(upstream), 'acp-agent.js'), 'utf8')
  assert.equal(await readFile(join(dirname(fixed), 'acp-agent.js'), 'utf8'), correctedSource(source))
  assert.throws(() => correctedSource(source + '\n'), /exact reviewed upstream/)
})

test('Claude initialization and rejected prompt do not spawn short-lived auth probes; unchanged upstream is a positive control', {skip: process.platform === 'win32', timeout: 30000}, async t => {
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
  const profile = new ClaudeCodeProfile()
  for (const original of [true, false]) {
    await writeFile(record, '')
    // The unchanged upstream release is the positive control for the correction.
    const fixed = bridgeEntry(profile)!, entry = original ? join(dirname(dirname(fixed)), 'dist', 'index.js') : fixed
    await promisify(execFile)(process.execPath, [script, pathToFileURL(join(dirname(entry), 'acp-agent.js')).href], {
      env: {PATH: dirname(process.execPath), HOME: directory, CLAUDE_CONFIG_DIR: directory, CLAUDE_CODE_EXECUTABLE: executable}, timeout: 10000,
    })
    const lines = (await readFile(record, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    assert.deepEqual(lines, original ? [['auth', 'status', '--json'], ['auth', 'status', '--json']] : [])
  }
})

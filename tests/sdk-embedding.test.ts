import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {pythonExecutable} from '../adapters/runners/python.ts'
import {sdkReference} from '../docs/sdk-reference.ts'
import {launch} from './fixtures/cli-runtime.ts'
import {storageDirectory} from './fixtures/storage-directory.ts'

const exec = promisify(execFile)

test('a clean SDK project embeds work and shares durable CLI sessions with an installed Python client', {timeout: 120000}, async t => {
  const lifetime = await storageDirectory(t, 'berry-embedded-sdk-')
  const root = resolve(import.meta.dirname, '..'), directory = lifetime.path
  const built = join(directory, 'built'), consumer = join(directory, 'consumer')
  // Qualification can be launched directly by Node as well as by npm.
  const npmCLI = process.env.npm_execpath ?? (process.platform === 'win32' ? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : undefined)
  const npm = (args: string[], cwd: string) => npmCLI
    ? exec(process.execPath, [npmCLI, ...args], {cwd, signal: t.signal})
    : exec('npm', args, {cwd, signal: t.signal})
  // Install exactly the two archives linked by the generated download page.
  const reference = await sdkReference(root, built)
  const downloads = [...reference.matchAll(/\]\((\/downloads\/[^)\s]+)\)/g)].map(match => join(built, 'public', match[1]!))
  const tarball = downloads.find(file => file.endsWith('.tgz')), wheel = downloads.find(file => file.endsWith('.whl'))
  assert.ok(tarball && wheel)
  await mkdir(consumer)
  const {dependencies, devDependencies} = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  await writeFile(join(consumer, 'package.json'), JSON.stringify({type: 'commonjs', devDependencies: {
    typescript: dependencies.typescript, '@types/node': devDependencies['@types/node'],
  }}))
  await npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', tarball], consumer)
  await cp(process.env.BERRY_EMBEDDING_CLIENT ?? join(root, 'tests/fixtures/embedding-client.mts'), join(consumer, 'main.mts'))
  const guide = await readFile(process.env.BERRY_SDK_GUIDE ?? join(root, 'docs/content/sdk.md'), 'utf8')
  const blocks = [...guide.matchAll(/^```(ts|python)\b([^\r\n]*)\r?\n([\s\S]*?)\r?\n```$/gm)]
  async function example(language: 'ts' | 'python', index: number) {
    const block = blocks.filter(match => match[1] === language)[index]
    assert.ok(block, 'Missing SDK example for ' + language)
    const filename = /\btitle="([\w.-]+)"/.exec(block[2]!)?.[1]
    assert.ok(filename)
    await writeFile(join(consumer, filename), block[3]!)
    return filename
  }
  const startNode = await example('ts', 0)
  const startPython = await example('python', 0)
  const resume = {node: await example('ts', 1), python: await example('python', 1)}
  // External TypeScript programs must compile against the installed declarations.
  await exec(process.execPath, [join(consumer, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--exactOptionalPropertyTypes',
    '--target', 'ES2024', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--lib', 'ES2024,DOM',
    '--types', 'node', 'main.mts', startNode, ...(resume ? [resume.node] : [])], {cwd: consumer, signal: t.signal})
  const result = await exec(process.execPath, ['main.mts'], {cwd: consumer, signal: t.signal})
  assert.equal(result.stdout.trim(), 'embedded execution completed')
  const venv = join(consumer, '.venv')
  await exec(pythonExecutable(), ['-m', 'venv', venv], {signal: t.signal})
  const python = join(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  await exec(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-deps', '--no-index', wheel], {cwd: consumer, signal: t.signal})
  const agent = join(consumer, 'agent'), manifest = join(agent, 'berry.json'), store = join(directory, 'history.sqlite')
  await mkdir(agent)
  await writeFile(manifest, JSON.stringify({
    name: 'consumer.review',
    main: 'review.mjs#main',
    entries: {review: 'review.mjs#main', echo: 'echo.mjs#echo', handover: 'handover.mjs#main'},
  }))
  await cp(join(root, 'examples/echo/MAIN.mjs'), join(agent, 'echo.mjs'))
  const recovery = await readFile(join(root, 'docs/content/recovery.md'), 'utf8')
  const handover = /^```js title="MAIN.mjs"\r?\n([\s\S]*?)\r?\n```$/m.exec(recovery)
  assert.ok(handover, 'The SDK guide links to a runnable handover routine')
  await writeFile(join(agent, 'handover.mjs'), handover[1]!)
  await writeFile(join(agent, 'review.mjs'), 'export function main({name, file = null}) {return {message: "Reviewed by " + name, file}}')
  await writeFile(join(consumer, 'report.csv'), 'team,total\nBerry,42\n')
  const host = await launch(lifetime, directory, manifest, store)
  const env = {...process.env, BERRY_RUNTIME_URL: host.url, BERRY_SERVER_TOKEN: host.token, BERRY_BINDING: host.entries.review!}
  await writeFile(join(consumer, 'client.mjs'), `import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {Berry} from '@berry/sdk'
const client = new Berry({url: process.env.BERRY_RUNTIME_URL, token: process.env.BERRY_SERVER_TOKEN})
try {
  const report = new Blob([await readFile('report.csv')], {type: 'text/csv'})
  const events = await Array.fromAsync(client.startSession({binding: process.env.BERRY_BINDING, input: {name: 'Ada', file: null}, requestId: 'shared', persist: true, recordWorkspace: true,
    files: [{at: '/file', filename: 'report.csv', body: report}]}, AbortSignal.timeout(10000), {stream: true}))
  assert.equal(events[0].type, 'admitted')
  const last = events.at(-1)
  assert.equal(last.type, 'outcome')
  assert.equal(last.value.status, 'completed')
  assert.equal(last.value.value.message, 'Reviewed by Ada')
  assert.equal(typeof last.value.value.file.$ref, 'string')
  console.log(JSON.stringify(events[0].value))
} finally {client.dispose()}
`)
  const admitted = JSON.parse((await exec(process.execPath, ['client.mjs'], {cwd: consumer, env, signal: t.signal})).stdout)
  await host.stop()
  const reopened = await launch(lifetime, directory, manifest, store)
  await writeFile(join(consumer, 'client.py'), `import json, os
from berry import Berry
client = Berry(url=os.environ["BERRY_RUNTIME_URL"], token=os.environ["BERRY_SERVER_TOKEN"])
with open("report.csv", "rb") as report:
    upload = {"at":"/file","filename":"report.csv","body":report,"bytes":os.fstat(report.fileno()).st_size,"mediaType":"text/csv"}
    stream = client.start_session({"binding":os.environ["BERRY_BINDING"],"input":{"name":"Ada","file":None},"requestId":"shared","persist":True,"recordWorkspace":True,"files":[upload]}, stream=True)
    upload.clear()
    assert report.tell() == 0
    events = list(stream)
    assert events[0]["type"] == "admitted"
    receipt = events[0]["value"]
outcome = client.read_session(receipt["sessionId"])["call"]["outcome"]
assert outcome["status"] == "completed" and outcome["value"]["message"] == "Reviewed by Ada"
event = next(row for row in client.history.read_entries(receipt["sessionId"])["entries"] if row["type"] == "call.outcome")
file = dict(position=event["position"], ref=outcome["value"]["file"]["$ref"])
with open("report.csv", "rb") as report:
    assert b"".join(client.history.read_file(receipt["sessionId"], **file)) == report.read()
assert [row["id"] for row in client.list_sessions(persist=True)["items"]] == [receipt["sessionId"]]
fork = client.fork_session(receipt["sessionId"], {"position":event["position"],"mode":"call","allowEffects":True})
branch = fork["sessionId"]
assert branch != receipt["sessionId"]
assert list(client.stream_session_events(branch))[-1]["value"] == outcome
history = client.history.read_entries(branch, ancestors=True)["entries"]
assert history[0]["position"] != event["position"]
assert history[-1]["type"] == "call.outcome"
client.delete_session(branch)
print(json.dumps(receipt))
`)
  const replay = await exec(python, ['-I', 'client.py'], {cwd: consumer, signal: t.signal, env: {...env, BERRY_RUNTIME_URL: reopened.url}})
  assert.deepEqual(JSON.parse(replay.stdout), admitted)
  const guideEnv = {...env, BERRY_RUNTIME_URL: reopened.url, BERRY_BINDING: reopened.entries.echo!}
  const guideRun = await exec(process.execPath, [startNode], {cwd: consumer, signal: t.signal, env: guideEnv})
  const id = /^Session (\S+)$/m.exec(guideRun.stdout)?.[1]
  assert.ok(id, 'The unchanged application must observe admission')
  assert.deepEqual((await reopened.client.readSession(id, t.signal)).call.outcome, {status: 'completed', value: {message: 'Hello, Ada!'}})
  const run = await exec(python, ['-I', startPython], {cwd: consumer, signal: t.signal, env: guideEnv})
  const pythonId = /^Session (\S+)$/m.exec(run.stdout)?.[1]
  assert.ok(pythonId)
  assert.notEqual(pythonId, id, 'Independent submissions start independent sessions')
  assert.match(run.stdout.trim().split('\n').at(-1)!, /Hello, Ada!/)
  const material = 'The migration is complete.', edit = 'Monitor errors for one hour.'
  const draft = 'Handover: ' + material, note = draft + ' / ' + edit
  for (const [command, ...args] of [[process.execPath, resume.node], [python, '-I', resume.python]] as const) {
    const {sessionId} = await reopened.client.startSession({binding: reopened.entries.handover!, input: material,
      persist: true, requestId: args.at(-1)!}, t.signal)
    const {stdout} = await exec(command, args, {cwd: consumer, signal: t.signal, env: {...guideEnv, BERRY_SESSION_ID: sessionId}})
    const rawLines = stdout.trim().split(/\r?\n/)
    const lines: string[] = []
    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i]!
      if (/^(?:activity|progress|telemetry) /.test(line)) {
        if (line.endsWith('{')) while (i + 1 < rawLines.length && rawLines[++i] !== '}') {}
        continue
      }
      lines.push(line)
    }
    assert.deepEqual(lines.slice(0, 3), [draft, 'input ' + edit, 'output ' + note])
    assert.match(stdout, /^outcome /m)
    assert.deepEqual((await reopened.client.readSession(sessionId, t.signal)).call.outcome, {status: 'completed', value: note})
  }
})

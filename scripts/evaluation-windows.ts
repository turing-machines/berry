import assert from 'node:assert/strict'
import {spawn, execFileSync} from 'node:child_process'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {join, resolve, win32} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {prepareDesktop, hostPath, windowsPath, windowsArgument} from '../evals/windows/platform.ts'
import {lease} from '../evals/lease.ts'
import {runExperiment} from '../evals/runner.ts'

const directory = process.argv[2] ?? resolve('clients/desktop/release/win-unpacked')
const node = process.env.BERRY_WINDOWS_NODE ?? 'C:\\Berry\\resources\\runtime\\node\\node.exe'
const association = () => execFileSync(hostPath(node), ['-e', `const {execFileSync}=require('node:child_process');
try {process.stdout.write(execFileSync(process.env.SystemRoot+'\\\\System32\\\\reg.exe',['query','HKCU\\\\Software\\\\Classes\\\\berry','/s']))}
catch(error) {if(error.status!==1) throw error; process.stdout.write('absent')}`], {encoding: 'utf8'})
const associationBefore = association()
const runtime = await prepareDesktop(process.cwd(), directory, node, resolve('clients/app/node_modules'))
const work = hostPath(win32.join(runtime.root, 'job-witness-' + randomUUID()))
await mkdir(work)
const release = await lease('desktop-cache-use:' + randomUUID(), work, hostPath(runtime.root))
try {
  const childCode = join(work, 'child.cjs')
  await writeFile(childCode, `const {spawn}=require('node:child_process'); const {writeFileSync}=require('node:fs');
const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'}); child.unref();
writeFileSync(process.argv[2], JSON.stringify([process.pid,child.pid])); setInterval(()=>{},1000);`)
  for (const mode of ['parent-exit', 'pipe-loss', 'supervisor-killed', 'deadline']) {
    const pids = join(work, mode + '.json')
    const command = [runtime.node, windowsPath(childCode), windowsPath(pids)].map(windowsArgument).join(' ')
    const process = spawn(hostPath(runtime.job), [mode === 'deadline' ? '2000' : '20000', windowsPath(work), command], {stdio: 'pipe'})
    let diagnostics = ''
    process.stderr.on('data', value => {diagnostics += value})
    const done = new Promise(resolve => process.once('close', resolve))
    const deadline = Date.now() + 10000
    let owned: number[] | undefined
    while (!owned && Date.now() < deadline) {owned = await readFile(pids, 'utf8').then(JSON.parse).catch(() => undefined); if (!owned) await delay(100)}
    assert.ok(owned, diagnostics)
    if (mode === 'pipe-loss') process.stdin.end()
    if (mode === 'supervisor-killed') process.kill('SIGKILL')
    if (mode === 'parent-exit') execFileSync(hostPath(runtime.node), ['-e', `process.kill(${owned[0]})`])
    await done
    await delay(300)
    const alive = execFileSync(hostPath(runtime.node), ['-e', `console.log(JSON.stringify(${JSON.stringify(owned)}.filter(pid=>{try{process.kill(pid,0);return true}catch{return false}})))`], {encoding: 'utf8'})
    assert.deepEqual(JSON.parse(alive), [], mode + ': no root or detached descendant may survive')
    console.log('PASS Windows Job: ' + mode)
  }
} finally {await release()}
const result = await runExperiment({root: process.cwd(), scenario: 'evals/scenarios/desktop-smoke.ts', desktop: {directory, node}, repetitions: 2,
  onStart: directory => console.log('Windows trials: ' + directory)})
assert.equal(result.consecutive, 2, JSON.stringify(result.trials))
console.log('PASS: two isolated Windows desktop trials with retained evidence')

const negative = await runExperiment({root: process.cwd(), scenario: 'evals/fixtures/desktop-failure.ts', desktop: {directory, node}})
assert.equal(negative.trials[0]?.status, 'error')
assert.equal(negative.trials[0]?.assessment?.grades[0]?.status, 'fail')
assert.ok(negative.trials[0]?.errors.every(error => !error.phase.startsWith('collect:')))
console.log('PASS: failed Windows journey retains evidence and closes the desktop')
assert.equal(association(), associationBefore, 'Isolated profiles must preserve the OS protocol association')
console.log('PASS: native protocol association is unchanged')

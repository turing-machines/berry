// Real Windows compatibility witness through the installed Linux host boundary.
import {readFile, writeFile, mkdir} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {createHash, randomUUID} from 'node:crypto'
import {spawn, execFileSync, fork} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'

const [trial, buildPath, outputPath] = process.argv.slice(2)
if (!trial || !buildPath || !outputPath || !process.env.BERRY_WORKLOAD_WINDOWS_JOB) throw Error('Run through the installed workload host: retained-trial widget-build.json output-directory')
if (process.argv[5] !== '--worker') {
  // Reproduce both frozen worker boundaries: fork and the nightly spawn.
  const spawning=process.argv[5]==='--spawn'
  const parameters=[trial,buildPath,outputPath,spawning?'--worker':'--spawn']
  const options={execArgv:[],env:{PATH:process.env.PATH,BERRY_WORKLOAD_ID:process.env.BERRY_WORKLOAD_ID},stdio:['inherit','inherit','inherit','ipc']}
  const child=spawning?spawn(process.execPath,[fileURLToPath(import.meta.url),...parameters],options):fork(fileURLToPath(import.meta.url),parameters,options)
  process.exit(await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>resolve(code??125))}))
}
const output = resolve(outputPath)
await mkdir(output, {recursive:true})
const index = JSON.parse(await readFile(join(trial, 'evidence/index.json'), 'utf8'))
const invocation = index.entries.find(entry => entry.name === 'windows-job/invocation')
const {command:legacy} = JSON.parse(await readFile(join(trial, 'evidence/objects', invocation.hash), 'utf8'))
const digest = async path => createHash('sha256').update(await readFile(path)).digest('hex')
const originalHash = await digest(legacy)
const installed = JSON.parse(await readFile(process.env.BERRY_WORKLOAD_WINDOWS_JOB, 'utf8'))
const build = JSON.parse(await readFile(buildPath, 'utf8'))
if (await digest(installed.hostExecutable) !== installed.sha256 || await digest(build.executable) !== build.exeSha256) throw Error('Delivery identity changed')
const wp = path => execFileSync('wslpath', ['-w', path], {encoding:'utf8'}).trim()
const quote = value => "'" + value.replaceAll("'", "''") + "'"
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const fixture = join(installed.cacheDirectory, 'dispatch-witness-' + randomUUID())
await mkdir(fixture)
await writeFile(join(fixture, 'mode'), 'unrestricted\n')
const children = []
function launch(body, milliseconds=55000) {
  const command = '"' + powershell + '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ' + Buffer.from(body, 'utf16le').toString('base64')
  const child = spawn(legacy, [String(milliseconds), wp(fixture), command, wp(fixture), 'dispatch-witness'], {stdio:['pipe','pipe','pipe']})
  let stdout='', stderr=''
  child.stdout.on('data', chunk => {stdout += chunk}); child.stderr.on('data', chunk => {stderr += chunk})
  const done = new Promise((resolve,reject) => {child.on('error',reject);child.on('close',(code,signal)=>resolve({code,signal,stdout,stderr}))})
  const owned={child,done}; children.push(owned); return owned
}
async function bounded(promise, milliseconds=60000) {
  let timer
  try {return await Promise.race([promise, new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Windows witness deadline')),milliseconds)})])}
  finally {clearTimeout(timer)}
}
async function marker(path) {
  const deadline=performance.now()+10000
  while(performance.now()<deadline) {
    try {return JSON.parse(await readFile(path,'utf8'))}
    catch(error) {if(error.code!=='ENOENT' && !(error instanceof SyntaxError))throw error}
    await delay(25)
  }
  throw Error('Windows child did not publish its original identity')
}
function capture(path) {
  return '$ErrorActionPreference="Stop";$self=Get-CimInstance Win32_Process -Filter ("ProcessId="+$PID);$parent=Get-Process -Id $self.ParentProcessId;' +
    '[IO.File]::WriteAllText('+quote(wp(path))+',(@{pid=$PID;parent=$parent.Id;helper=$parent.Path}|ConvertTo-Json -Compress));'
}
try {
  const parentReceipt = join(output,'parent.json')
  const body = capture(parentReceipt) + '& ' + quote(wp(resolve('evals/host/test-mode.ps1'))) + ' -Job ' + quote(installed.executable) +
    ' -Widget ' + quote(wp(build.executable)) + ' -Output ' + quote(wp(join(output,'windows.json')))
  const first = await bounded(launch(body).done)
  await writeFile(join(output,'windows.log'), first.stdout+first.stderr)
  if (first.code !== 0) throw Error('Legacy invocation failed: '+first.stderr)
  const parent = JSON.parse(await readFile(parentReceipt,'utf8'))
  if (parent.helper.toLowerCase() !== installed.executable.toLowerCase()) throw Error('Legacy invocation ran an old helper')
  const original = launch(capture(join(output,'cancel.json'))+'Start-Sleep -Seconds 120',20000)
  const peer = launch(capture(join(output,'peer.json'))+'Start-Sleep -Seconds 120',20000)
  const originalChild = await marker(join(output,'cancel.json')), peerChild = await marker(join(output,'peer.json'))
  original.child.stdin.end()
  const cancelled = await bounded(original.done,10000)
  if (cancelled.code !== 125 || peer.child.exitCode !== null) throw Error('Cancellation did not preserve the independent peer')
  const inspect = launch('$a=Get-Process -Id '+originalChild.pid+' -ErrorAction SilentlyContinue;$b=Get-Process -Id '+peerChild.pid+' -ErrorAction SilentlyContinue;if($a -or -not $b){exit 9}',10000)
  if ((await bounded(inspect.done,12000)).code !== 0) throw Error('Cancellation left descendants or stopped a peer')
  peer.child.stdin.end()
  if ((await bounded(peer.done,10000)).code !== 125) throw Error('Peer cancellation failed')
  const deadline = await bounded(launch('Start-Sleep -Seconds 120',750).done,10000)
  if (deadline.code !== 124) throw Error('Original execution deadline was lost')
  if (await digest(legacy) !== originalHash) throw Error('The retained helper was rewritten')
  const result={passed:true,legacy,legacySha256:originalHash,installed:installed.executable,installedSha256:installed.sha256,
    actualParent:parent,missingSensorStartup:true,cancellationPreservesPeer:true,deadlinePreserved:true,retainedImageUnchanged:true,
    nativeSwitches:JSON.parse((await readFile(join(output,'windows.json'),'utf8')).replace(/^\uFEFF/,''))}
  await writeFile(join(output,'verified.json'),JSON.stringify(result,null,2)+'\n')
  console.log(JSON.stringify(result,null,2))
} finally {
  for (const owned of children) owned.child.stdin.end()
  await Promise.allSettled(children.map(owned=>bounded(owned.done,10000)))
}

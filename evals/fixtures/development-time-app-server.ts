import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {setTimeout as delay} from 'node:timers/promises'

// The public app-server JSONL surface keeps the native process alive after a
// failed turn. This distinguishes turn outcome from process/telemetry shutdown.
export async function nativeAppServerTurn(args: string[], cwd: string) {
  const child = spawn('codex', ['app-server', '--stdio', ...args], {cwd, stdio: ['pipe', 'pipe', 'pipe']})
  let stdout = '', stderr = '', sequence = 0, finalText = ''
  const pending = new Map<number, {resolve: (value: any) => void, reject: (error: Error) => void}>()
  let completed: (value: string) => void = () => {}
  const terminal = new Promise<string>(resolve => {completed = resolve})
  const closed = new Promise<{code: number | null, signal: string | null}>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({code, signal}))
  })
  const reader = createInterface({input: child.stdout})
  reader.on('line', line => {
    stdout = (stdout + line + '\n').slice(-65536)
    const value = JSON.parse(line)
    if (typeof value.id === 'number') {
      const entry = pending.get(value.id)
      if (entry) {
        pending.delete(value.id)
        if (value.error) entry.reject(new Error(value.error.message))
        else entry.resolve(value.result)
      }
    }
    if (value.method === 'item/agentMessage/delta') finalText += value.params.delta
    if (value.method === 'turn/completed') completed(value.params.turn.status)
  })
  child.stderr.on('data', bytes => {stderr = (stderr + bytes.toString()).slice(-65536)})
  const request = (method: string, params: object) => Promise.race([
    new Promise<any>((resolve, reject) => {
      const id = ++sequence
      pending.set(id, {resolve, reject})
      child.stdin.write(JSON.stringify({id, method, params}) + '\n')
    }), closed.then(() => {throw new Error('Native app-server exited before its response')}),
  ])
  let force: ReturnType<typeof setTimeout> | undefined
  const deadline = setTimeout(() => {
    child.kill('SIGTERM')
    force = setTimeout(() => child.kill('SIGKILL'), 5000)
  }, 30000)
  try {
    await request('initialize', {clientInfo: {name: 'berry-development-timing', title: 'Berry timing witness', version: '1'}, capabilities: {experimentalApi: true}})
    child.stdin.write(JSON.stringify({method: 'initialized', params: {}}) + '\n')
    const thread = await request('thread/start', {cwd, model: 'timing-witness', modelProvider: 'berry-timing-witness',
      approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true})
    await request('turn/start', {threadId: thread.thread.id, input: [{type: 'text', text: 'Local timing witness.', text_elements: []}]})
    const turnStatus = await Promise.race([terminal, closed.then(() => {throw new Error('App-server exited before turn outcome')})])
    // The standard asynchronous exporter remains alive through turn completion.
    await delay(2000)
    child.stdin.end()
    const result = await closed
    return {...result, stdout, stderr, sessionId: thread.thread.id as string, turnStatus, finalText}
  } finally {
    clearTimeout(deadline)
    clearTimeout(force)
    reader.close()
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      await closed
    }
  }
}

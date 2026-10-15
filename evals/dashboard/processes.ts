import {execFileSync, spawn} from 'node:child_process'
import {closeSync, existsSync, openSync} from 'node:fs'
import {readFile, readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {credentialName} from '../evidence.ts'
import {alive, type ProcessIdentity} from '../nightly/process.ts'

// Processes the review page starts for the person: review sessions, model
// reviews and journey runs.

export type Start = (command: string, args: readonly string[], options: Readonly<{cwd: string; output: string; log: string; environment: NodeJS.ProcessEnv}>) => number

// They outlive the page that started them. On Linux the page runs inside a
// workload whose cgroup is ended with it, so they start as transient systemd
// user services instead; a detached child would share that cgroup.
export const startProcess: Start = (command, args, options) => {
  if (process.platform !== 'linux') {
    const output = openSync(options.output, 'w'), log = openSync(options.log, 'w')
    try {
      const child = spawn(command, args, {cwd: options.cwd, detached: true, stdio: ['ignore', output, log], env: options.environment})
      child.on('error', () => {})
      child.unref()
      if (!child.pid) throw new Error('Could not start ' + command)
      return child.pid
    } finally {closeSync(output); closeSync(log)}
  }
  const executable = command.includes('/') ? command
    : (options.environment.PATH ?? '').split(':').map(directory => join(directory, command)).find(path => existsSync(path))
  if (!executable) throw new Error('Command is not on PATH: ' + command)
  const unit = `berry-ux-${randomUUID()}`
  execFileSync('systemd-run', ['--user', '--unit', unit, '--collect', '--quiet', `--property=WorkingDirectory=${options.cwd}`,
    `--property=StandardOutput=file:${options.output}`, `--property=StandardError=file:${options.log}`,
    ...Object.entries(options.environment).flatMap(([key, value]) => value === undefined || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? [] : [`--setenv=${key}=${value}`]),
    '--', executable, ...args], {stdio: 'ignore', timeout: 30000})
  const pid = Number(execFileSync('systemctl', ['--user', 'show', '--property=MainPID', '--value', unit], {encoding: 'utf8', timeout: 30000}).trim())
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`${command} ended before it could be observed; see ${options.log}`)
  return pid
}

// Pause, resume and stop reach the whole process tree: a session's builds and
// journeys are its descendants. A signal goes only to the recorded process
// itself, never to a later process that reused its PID.
export const signalTree = async (owner: ProcessIdentity, signal: NodeJS.Signals) => {
  if (!await alive(owner)) return
  const children = new Map<number, number[]>()
  if (process.platform === 'linux') for (const entry of (await readdir('/proc')).filter(entry => /^\d+$/.test(entry))) {
    const stat = await readFile(`/proc/${entry}/stat`, 'utf8').catch(() => '')
    const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
    if (parent) children.set(parent, [...children.get(parent) ?? [], Number(entry)])
  }
  const tree = [owner.pid]
  for (let index = 0; index < tree.length; index++) tree.push(...children.get(tree[index]!) ?? [])
  for (const pid of tree) try {process.kill(pid, signal)} catch {/* The process already ended. */}
}

// They get the page's environment without credentials: credentials stay out
// of command lines, and the evaluation commands read the repository's
// credential file themselves. Without an API key, a session signs in as the
// person's Claude Code.
export const environment = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !credentialName(key)))

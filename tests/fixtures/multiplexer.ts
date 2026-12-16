import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {promisify} from 'node:util'
import {SystemClock} from '../../adapters/clock/system.ts'
import {LocalComputerResource} from '../../adapters/computer/resource.ts'

export const multiplexers = ['zellij', 'herdr', 'workmux', 'tuios', 'cmux'] as const
type Multiplexer = typeof multiplexers[number]
type Pane = {read(): Promise<string>; write(text: string): Promise<unknown>}
const exec = promisify(execFile)

// Herdr and workmux expose interactive shells. Preserve each CLI argument
// when typing the launch command into a POSIX shell or Windows PowerShell.
function shellCommand(argv: readonly string[]) {
  const windows = process.platform === 'win32'
  const quote = (arg: string) => "'" + arg.replaceAll("'", windows ? "''" : "'\\''") + "'"
  return (windows ? '& ' : 'exec ') + argv.map(quote).join(' ')
}

export async function installed(mux: Multiplexer) {
  try {await exec(mux, ['--version'], {timeout: 5000}); return true}
  catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error}
}

export async function until(read: () => Promise<string>, expected: string, signal: AbortSignal) {
  const deadline = Date.now() + 30000
  for (;;) {
    const text = await read()
    if (text.includes(expected)) return text
    assert.ok(Date.now() < deadline, `Missing "${expected}" on screen:\n${text}`)
    await delay(100, undefined, {signal})
  }
}

export async function startMultiplexer(mux: Multiplexer, root: string, name: string, cwd: string,
  env: Record<string, string>, signal: AbortSignal, cleanup: AsyncDisposableStack): Promise<(label: string, argv: string[]) => Promise<Pane>> {
  const run = async (program: string, args: string[], directory = cwd, environment = env, lifetime = signal) =>
    (await exec(program, args, {env: environment, cwd: directory, timeout: 10000, signal: lifetime})).stdout
  const target = mux === 'herdr' || mux === 'zellij' ? ['--session', name] : mux === 'tuios' ? ['--server', name]
    : mux === 'cmux' ? ['--socket', join(root, 'cmux.sock')] : ['-S', name]
  const control = (...args: string[]) => run(mux, [...target, ...args])
  const close = (...args: string[]) => cleanup.defer(async () => {
    await run(mux, [...target, ...args], cwd, env, AbortSignal.timeout(10000))
  })

  if (mux === 'cmux') {
    await control('server', 'ensure')
    close('server', 'stop')
    const workspace = JSON.parse(await control('--json', 'workspace', 'create', '--name', name)).value.workspace_id
    return async (_label, argv) => {
      const id = JSON.parse(await control('--json', 'workspace', workspace, 'run', '--', ...argv)).value.terminal_id
      return {read: async () => JSON.parse(await control('--json', 'terminal', id, 'screen', 'read')).text,
        write: text => control('terminal', id, 'write', '--bytes-base64', Buffer.from(text).toString('base64'))}
    }
  }
  if (mux === 'tuios') {
    await control('new', name, '--detach')
    close('kill-server')
    return async (label, argv) => {
      const id = (await control('new-window', label, '--session', name, '--cwd', cwd, '--print-id', '--', ...argv)).trim()
      return {read: () => control('capture-pane', '-s', name, '-w', id),
        write: text => control('send-keys', '-s', name, '-w', id, '--literal', '--', text)}
    }
  }
  if (mux === 'herdr') {
    const computer = new LocalComputerResource(name, env, new SystemClock())
    cleanup.defer(() => computer.close())
    await computer.start({command: mux, args: [...target, 'server'], cwd, timeout: 150000, bytes: 262144})
    await until(() => control('status', 'server'), 'status: running', signal)
    close('server', 'stop')
    await control('workspace', 'create', '--label', name, '--cwd', cwd)
    return async (label, argv) => {
      const id = JSON.parse(await control('tab', 'create', '--label', label, '--cwd', cwd)).result.root_pane.pane_id
      await control('pane', 'run', id, shellCommand(argv))
      return {read: () => control('pane', 'read', id, '--source', 'visible', '--format', 'text'),
        write: text => text.endsWith('\r') ? control('pane', 'run', id, text.slice(0, -1)) : control('pane', 'send-text', id, text)}
    }
  }
  if (mux === 'zellij') {
    await run(mux, ['attach', '--create-background', name])
    cleanup.defer(async () => {await run(mux, ['kill-session', name], cwd, env, AbortSignal.timeout(10000))})
    await until(() => control('action', 'list-panes', '--json'), '"is_plugin"', signal)
    return async (_label, argv) => {
      const id = (await control('run', '--floating', '--width', '95%', '--height', '95%', '--', ...argv)).trim()
      return {read: () => control('action', 'dump-screen', '--pane-id', id),
        write: text => control('action', 'write', '--pane-id', id, ...Array.from(Buffer.from(text), String))}
    }
  }

  // Workmux provisions real Git worktrees and windows on this private tmux server.
  const tmux = (...args: string[]) => run('tmux', ['-S', join(root, 'tmux.sock'), '-f', '/dev/null', ...args])
  await tmux('new-session', '-d', '-s', name, '-x', '100', '-y', '30', 'sleep', '180')
  cleanup.defer(async () => {await run('tmux', ['-S', join(root, 'tmux.sock'), 'kill-server'], cwd, env, AbortSignal.timeout(10000))})
  const repo = join(root, 'repo')
  const environment = {...env}
  await mkdir(repo)
  await run('git', ['init', '-q', '-b', 'main'], repo)
  await run('git', ['-c', 'user.name=Berry', '-c', 'user.email=test@localhost', 'commit', '--allow-empty', '-qm', 'Fixture'], repo)
  await writeFile(join(repo, '.workmux.yaml'), 'window_prefix: ""\n')
  environment.TMUX = (await tmux('display-message', '-p', '#{socket_path},#{pid},0')).trim()
  return async (label, argv) => {
    await run(mux, ['add', label, '--background', '--no-pane-cmds', '--parent-session', name], repo, environment)
    const id = (await tmux('display-message', '-p', '-t', name + ':=' + label, '#{pane_id}')).trim()
    await tmux('send-keys', '-t', id, '-l', shellCommand(argv), ';', 'send-keys', '-t', id, 'Enter')
    return {read: () => tmux('capture-pane', '-pt', id),
      write: text => text.endsWith('\r') ? tmux('send-keys', '-t', id, '-l', text.slice(0, -1), ';', 'send-keys', '-t', id, 'Enter')
        : tmux('send-keys', '-t', id, '-l', text)}
  }
}

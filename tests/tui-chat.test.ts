import assert from 'node:assert/strict'
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {delimiter, join, resolve} from 'node:path'
import {test} from 'node:test'
import {LocalComputerResource} from '../adapters/computer/resource.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {systemEnvironment} from '../adapters/secrets/environment.ts'
import {cliInvocation, runCli, selectRuntime} from './fixtures/cli-process.ts'
import {routePath} from '../server/routes.ts'

async function onlySession(env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const result = await runCli(['session', 'list', '--json'], env, {signal})
  assert.equal(result.code, 0, result.errors)
  const {items} = JSON.parse(result.output)
  assert.equal(items.length, 1)
  return items[0].id as string
}

test('berry run . opens the terminal agent and sends successive turns to the same session', {timeout: 60000}, async t => {
  const profile = await mkdtemp(join(tmpdir(), 'berry-tui-agent-'))
  const cwd = resolve('examples/tui-chat')
  // A conflicting system Node must not replace the interpreter Berry shipped.
  await writeFile(join(profile, process.platform === 'win32' ? 'node.exe' : 'node'), '#!/bin/sh\nexit 83\n', {mode: 0o700})
  const env = {...systemEnvironment(), PATH: profile + delimiter + (process.env.PATH || ''), BERRY_CONFIG_DIR: profile, BERRY_AUTO_UPDATE: '0',
    BERRY_TEST_SESSION_REQUESTS: join(profile, 'requests'),
    BERRY_MODEL_PROVIDER: 'openrouter', BERRY_MODEL: 'minimax/minimax-m3', OPENROUTER_API_KEY: 'fixture',
    NODE_OPTIONS: '--import=' + new URL('./fixtures/web-chat-model.mjs', import.meta.url).href}
  await selectRuntime(env, 'local', cwd)
  await selectRuntime(env, 'local')
  await selectRuntime(env, 'local', profile)
  const computer = new LocalComputerResource('test-terminal', env, new SystemClock())
  t.after(async () => {
    try {await runCli(['runtime', 'stop'], env)}
    finally {await computer.close(); await rm(profile, {recursive: true, force: true})}
  })
  const [command, args] = cliInvocation(process.env, ['run', '.', '--input', 'Oak'])
  const launch = {command, args, cwd, timeout: 50000, bytes: 262144, terminal: {cols: 110, rows: 30}}
  let terminal = await computer.start(launch)
  t.after(() => terminal.stop())
  async function screen(matches: (text: string) => boolean) {
    let view = await terminal.read()
    while (!matches(view.screen!.lines.join('\n'))) {
      assert.equal(view.state, 'running', view.screen!.lines.join('\n'))
      view = await terminal.observe(view.cursor, 5000, t.signal)
    }
    return view.screen!
  }
  const initial = await screen(text => text.includes('Berry Chat') && text.includes('Ctrl+] leaves the viewer') && text.includes('╭'))
  assert.match(initial.ansi, /\x1b\[\?1049h/)
  await screen(text => text.includes('Assistant: Oak'))
  // A multiplexer can deliver Enter before the text has been repainted.
  await terminal.write('Cedar', false, t.signal)
  await terminal.write('\r', false, t.signal)
  await screen(text => /Assistant:[\s\S]*Cedar/.test(text))
  await terminal.resize!(80, 24)
  await screen(text => text.split('\n').some(line => line.trimEnd().length === 80 && line.startsWith('╭') && line.trimEnd().endsWith('╮')))
  await terminal.write('Maple', false, t.signal)
  await screen(text => text.includes('> Maple'))
  await terminal.write('\x1d', false, t.signal)
  await terminal.done
  assert.equal(terminal.status.exitCode, 0)
  const shell = (await terminal.read()).screen!
  assert.doesNotMatch(shell.ansi, /\x1b\[\?1049h/)
  assert.doesNotMatch(shell.lines.join('\n'), /Started session/)
  const id = await onlySession(env, t.signal)
  const invocation = cliInvocation(process.env, ['session', 'open', id])
  terminal = await computer.start({...launch, command: invocation[0], args: invocation[1], cwd: profile})
  await screen(text => text.includes('Berry Chat') && text.includes('> Maple') && text.includes('You: Cedar'))
  await terminal.write('\r', false, t.signal)
  await screen(text => text.includes('You: Maple') && /Assistant:[\s\S]*Cedar[\s\S]*Maple/.test(text.split('You: Maple').at(-1)!))
  await terminal.write('retry once\r', false, t.signal)
  await screen(text => text.includes('HTTP 503') && text.includes('Attempt 2'))
  await screen(text => text.includes('Cedar / Maple / retry once'))
  await terminal.write('\x04', false, t.signal)
  await terminal.done
  assert.equal(terminal.status.exitCode, 0)
  const requests = (await readFile(env.BERRY_TEST_SESSION_REQUESTS, 'utf8')).trimEnd().split('\n')
  // A mistyped or nonexistent session ID reports Session not found, never a permission error.
  const typo = await runCli(['session', 'open', id + ']'], env, {signal: t.signal})
  assert.notEqual(typo.code, 0)
  assert.match(typo.errors, /was not found on this runtime/i)
  assert.doesNotMatch(typo.errors, /no grant|credential/i)
  // Exiting the TUI with Ctrl+D leaves the live WFI session open; session open reopens it cleanly.
  terminal = await computer.start({...launch, command: invocation[0], args: invocation[1], cwd: profile})
  await screen(text => text.includes('Berry Chat') && text.includes('You: Cedar') && text.includes('Cedar / Maple / retry once'))
  await terminal.write('\x04', false, t.signal)
  await terminal.done
  assert.equal(terminal.status.exitCode, 0)
  assert.equal(await onlySession(env, t.signal), id)
  // The preload observes the launcher's fetch calls. Both confirmed turns
  // reached the runtime from the separately launched package.
  assert.equal(requests.filter(request => request === 'POST ' + routePath('startSession')).length, 1)
  assert.ok(!requests.some(request => request.startsWith('POST ') && request.endsWith('/input')))
  const result = await runCli(['session', 'read', id, '--json'], env, {signal: t.signal})
  assert.equal(result.code, 0, result.errors)
  assert.equal(JSON.parse(result.output).id, id)
  assert.equal(JSON.parse(result.output).call.outcome, null)
  // Stopping a volatile session removes it; reopening reports that the session is no longer active.
  assert.equal((await runCli(['session', 'stop', id], env, {signal: t.signal})).code, 0)
  await t.waitFor(async () => {
    const read = await runCli(['session', 'read', id, '--json'], env, {signal: t.signal})
    assert.notEqual(read.code, 0)
    assert.match(read.errors, /no longer active/i)
  }, {timeout: 5000})
  const gone = await runCli(['session', 'open', id, '--json'], env, {signal: t.signal})
  assert.notEqual(gone.code, 0)
  assert.match(gone.errors, /no longer active/i)
  // Automation admits the same agent without borrowing a keyboard or screen.
  const headless = await runCli(['run', '.', '--background', '-p', '--json'], env, {cwd, signal: t.signal})
  assert.equal(headless.code, 0, headless.errors)
  const persistedId = JSON.parse(headless.output).sessionId
  assert.ok(persistedId)
  const open = cliInvocation(process.env, ['session', 'open', persistedId])
  terminal = await computer.start({...launch, command: open[0], args: open[1], cwd: profile})
  await screen(text => text.includes('Berry Chat') && text.includes('Ctrl+] leaves the viewer'))
  await terminal.write('\x1d', false, t.signal)
  await terminal.done
  assert.equal(terminal.status.exitCode, 0)
  // Stopping a persisted session keeps its history; reopening reports that the session has finished.
  assert.equal((await runCli(['session', 'stop', persistedId], env, {signal: t.signal})).code, 0)
  await t.waitFor(async () => {
    const read = await runCli(['session', 'read', persistedId, '--json'], env, {signal: t.signal})
    assert.equal(read.code, 0, read.errors)
    assert.equal(JSON.parse(read.output).status, 'cancelled')
  }, {timeout: 5000})
  const finished = await runCli(['session', 'open', persistedId, '--json'], env, {signal: t.signal})
  assert.notEqual(finished.code, 0)
  assert.match(finished.errors, /session has finished \(cancelled\)/i)
})

test('a line-oriented interface keeps shell output and ends with its session', {timeout: 60000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-inline-terminal-'))
  const project = join(root, 'package'), ui = join(project, 'ui')
  await mkdir(ui, {recursive: true})
  for (const file of ['berry.json', 'MAIN.mjs', 'chat.md', 'launch.json']) await copyFile(resolve('examples/tui-chat', file), join(project, file))
  // This interface never opens the session SDK. The host still owns its lifetime.
  await writeFile(join(ui, 'chat.mjs'), [
    "process.stdin.setRawMode(true)",
    "process.stdin.on('data', key => {",
    "  if (key.toString() === 'f') process.stdout.write('\\x1b[?1049h\\x1b[2J\\x1b[HAlternate screen')",
    "  if (key.toString() === 'p') process.stdout.write('\\x1b[?1049lBack inline\\r\\n')",
    "})",
    "console.log('Cedar line')",
    "console.log('Maple line')",
  ].join('\n'))
  const env = {...systemEnvironment(), BERRY_CONFIG_DIR: join(root, 'profile'), BERRY_AUTO_UPDATE: '0',
    BERRY_MODEL_PROVIDER: 'openrouter', BERRY_MODEL: 'minimax/minimax-m3', OPENROUTER_API_KEY: 'fixture',
    NODE_OPTIONS: '--import=' + new URL('./fixtures/web-chat-model.mjs', import.meta.url).href}
  await selectRuntime(env, 'local', project)
  await selectRuntime(env, 'local')
  const computer = new LocalComputerResource('inline-terminal', env, new SystemClock())
  t.after(async () => {
    try {await runCli(['runtime', 'stop'], env)}
    finally {await computer.close(); await rm(root, {recursive: true, force: true, maxRetries: 8, retryDelay: 100})}
  })
  assert.equal((await runCli(['runtime', 'start'], env, {cwd: project, signal: t.signal})).code, 0)
  const deployed = await runCli(['deploy', '.'], env, {cwd: project, signal: t.signal})
  assert.equal(deployed.code, 0, deployed.errors)
  const [cli, args] = cliInvocation(process.env, ['run', 'example.tui-chat', '--input', 'Oak'])
  const shell = "console.log('Previous shell output'); const p = require('node:child_process').spawn(process.argv[1],process.argv.slice(2),{stdio:'inherit'}); p.on('exit', code => {console.log('Back at shell'); process.exitCode = code})"
  const terminal = await computer.start({command: process.execPath, args: ['-e', shell, cli, ...args], cwd: project, timeout: 50000,
    bytes: 262144, terminal: {cols: 96, rows: 20}})
  t.after(() => terminal.stop())
  let frame = await terminal.read()
  while (!frame.screen!.lines.includes('Maple line')) {
    assert.equal(frame.state, 'running', frame.screen!.lines.join('\n'))
    frame = await terminal.observe(frame.cursor, 3000, t.signal)
  }
  assert.doesNotMatch(frame.screen!.ansi, /\x1b\[\?1049h/)
  const lines = frame.screen!.lines
  assert.equal(lines[0], 'Previous shell output')
  assert.equal(lines.indexOf('Cedar line'), lines.indexOf('Maple line') - 1)
  assert.doesNotMatch(lines.join('\n'), /Started session/)
  const id = await onlySession(env, t.signal)
  await terminal.write('f', false, t.signal)
  while (!frame.screen!.lines.includes('Alternate screen')) {
    assert.equal(frame.state, 'running')
    frame = await terminal.observe(frame.cursor, 3000, t.signal)
  }
  assert.match(frame.screen!.ansi, /\x1b\[\?1049h/)
  await terminal.write('p', false, t.signal)
  while (!frame.screen!.lines.includes('Back inline')) {
    assert.equal(frame.state, 'running')
    frame = await terminal.observe(frame.cursor, 3000, t.signal)
  }
  assert.doesNotMatch(frame.screen!.ansi, /\x1b\[\?1049h/)
  assert.equal(frame.screen!.lines[0], 'Previous shell output')
  const stopped = await runCli(['session', 'stop', id], env, {signal: t.signal})
  assert.equal(stopped.code, 0, stopped.errors)
  await terminal.done
  const final = (await terminal.read()).screen!
  assert.ok(final.lines.includes('Back at shell'))
  assert.equal(final.lines[0], 'Previous shell output')
})

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Pty} from '../components/computer/pty.ts'
import {SystemClock} from '../adapters/clock/system.ts'

// The native addon loads at the first launch, not at import, so a host that
// never opens a terminal starts without it. An actual launch must still reach it.
test('a terminal launch loads the native addon and retains the screen and exit of its process', async () => {
  const terminal = new Pty({command: process.execPath, args: ['-e', "process.stdout.write('terminal works')"], cwd: process.cwd(),
    timeout: 10000, bytes: 65536, terminal: {cols: 80, rows: 24}}, {PATH: process.env.PATH ?? ''}, new SystemClock())
  await terminal.done
  const observed = await terminal.read()
  assert.equal(observed.state, 'exited')
  assert.equal(observed.exitCode, 0)
  assert.match(observed.screen!.lines.join('\n'), /terminal works/)
})

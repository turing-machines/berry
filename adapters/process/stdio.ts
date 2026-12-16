import {spawn} from 'node:child_process'
import {isatty} from 'node:tty'

// The caller assigns the descriptors its child actually uses.
export function spawnProcess(command: string, args: readonly string[], cwd: string | undefined, env: Readonly<Record<string, string>>,
  stdio: (number | 'ignore' | 'pipe')[]) {
  const child = spawn(command, args, {cwd, env, shell: false, detached: process.platform !== 'win32', windowsHide: true,
    stdio})
  if (process.platform !== 'win32' && typeof stdio[1] === 'number' && isatty(stdio[1])) {
    // POSIX delivers size changes to the foreground group. Our child leads a
    // separate group for cleanup. Windows delivers them through console input.
    const resize = () => {child.kill('SIGWINCH')}
    process.on('SIGWINCH', resize)
    child.once('close', () => process.off('SIGWINCH', resize))
  }
  return child
}

import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

// A review session runs as the person, beside other runs and sessions whose
// desktops share the same evaluation directories and runtime artifacts, so a
// matching path or name never makes a process its own. This Claude Code
// PreToolUse hook checks each shell command before it runs: terminating
// Windows processes is refused (a session ends its own evaluation desktop by
// ending its `npm run eval` process, whose Windows job closes with it), so is
// stopping processes by name, group or service, and `kill` is allowed only for
// the session's own processes: those in its control group. The review page
// starts each session as its own systemd service, and a process stays in that
// group when its parent exits. A script that kills a process by itself is
// beyond what a command check sees; this closes the ordinary path. Journey runs
// belong to the review page, which starts them for the session, so a run goes
// on when its session is paused or stopped; the session does not start them.

const windows = /\b(?:taskkill|tskill|Stop-Process)\b|\.Kill\(\)|\bcall\s+terminate\b|-MethodName\s+Terminate\b/i
const named = /(?:^|[\s;&|(`])(?:pkill|killall|fuser\s+(?:-\S+\s+)*-k)\b|\bsystemctl\b[^;&|\n]*\b(?:stop|kill|restart)\b/i
const journey = /(?:\bnpm\s+run\s+eval\s+--|\bscripts\/eval\.ts)\s+(?:run|suite)\b/
// How a session asks the review page at `page` to run a journey from its worktree (evals/dashboard/page.ts).
export const pageCommand = (page: string) => `node ${fileURLToPath(new URL('./page.ts', import.meta.url))} ${page}`
const asking = (page: string) => `Ask the review page to run it from this worktree and wait for its end: \`${pageCommand(page)} run <scenario path>\`; if it still runs after nine minutes, \`${pageCommand(page)} wait <run>\` waits again.`

// Why the command may not run, or nothing when it may. Process IDs a command
// reads from a file, as in `kill $(cat server.pid)`, are read from that file.
export function refusal(command: string, own: (pid: number) => boolean, read: (path: string) => string | undefined = () => undefined, page = 'http://localhost:4848/'): string | undefined {
  command = command.replace(/\$\(\s*cat\s+([^\s)]+)\s*\)|`\s*cat\s+([^\s`]+)\s*`/g, (text, a: string | undefined, b: string | undefined) => read((a ?? b)!)?.trim() || text)
  if (windows.test(command)) return 'Windows processes may be the desktops of other runs and sessions. End your own evaluation by ending its `npm run eval` process; its desktop closes with it.'
  if (named.test(command)) return 'Stopping processes by name, group or service can stop the work of other runs and sessions. Stop your own processes by their process ID.'
  if (journey.test(command)) return `Journey runs belong to the review page, so a run goes on when this session is paused or stopped. ${asking(page)}`
  for (const match of command.matchAll(/(?:^|[\s;&|(`])kill\b([^;&|)`\n]*)/g)) {
    const operands = match[1]!.trim().split(/\s+/).filter(Boolean), pids: string[] = []
    let probe = false
    for (let index = 0; index < operands.length; index++) {
      const operand = operands[index]!
      if (operand === '-s' || operand === '-n') {index++; continue}
      if (operand === '-0') probe = true
      if (operand === '--' || /^-(?:\d+|[A-Z]+|SIG[A-Z]+)$/i.test(operand)) continue
      pids.push(operand)
    }
    // Signal 0 only asks whether a process exists.
    if (probe) continue
    if (!pids.length) return 'Name the process IDs to stop; IDs read from a list or a search can belong to other runs and sessions.'
    for (const pid of pids) if (pid !== '$!' && !/^%\d*$/.test(pid) && !(/^\d+$/.test(pid) && own(Number(pid))))
      return `Process ${pid} is not one this session started. Stop only your own processes; other runs and sessions share this machine.`
  }
  return undefined
}

const group = (pid: number | 'self') => {
  try {return readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim()} catch {return undefined}
}

// The hook runs in its session's control group.
export function owned(pid: number): boolean {
  const own = group('self')
  return own !== undefined && group(pid) === own
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  const input = JSON.parse(Buffer.concat(chunks).toString() || '{}') as {tool_name?: string; tool_input?: {command?: unknown}}
  const read = (path: string) => {try {return readFileSync(resolve(path.replace(/^['"]|['"]$/g, '')), 'utf8')} catch {return undefined}}
  // The review page that started the session is the hook's argument.
  const reason = input.tool_name === 'Bash' && typeof input.tool_input?.command === 'string' ? refusal(input.tool_input.command, owned, read, process.argv[2]) : undefined
  // Exit status 2 blocks the call and gives the reason to the session.
  if (reason) {process.stderr.write(reason + '\n'); process.exitCode = 2}
}

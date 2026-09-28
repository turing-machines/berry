import type { Tool } from '../../machine/control/tool.ts'
import { validateInput } from '../../machine/control/tool-definition.ts'
import type { Processes, Command, Input } from './processes.ts'

export const commandPort = { input: false, output: true, limits: { messages: 4096, bytes: 1048576, pending: 1 } }

export function processTools(processes: Processes): readonly Tool[] {
  const exec: Tool = {
    definition: {
      name: 'exec',
      description: `Run an executable with an argument array in the workspace. Host platform: ${processes.platform}. Available Node runtime: ${JSON.stringify(processes.runtime)}. Use that executable directly with args:["-e","JavaScript"] or a script path; no shell or separately installed runtime is required. cwd defaults to the workspace root; it may be relative to that root or absolute within it. No implicit shell. Without yield_time_ms, stdin closes and the command ends within 30 seconds. With yield_time_ms, return a host-owned session_id for write_stdin; the process keeps stdin open and runs until exit, termination, its fixed timeout, output limit or host shutdown. Sessions share this computer. Inspect exitCode to judge success.`,
      input: { type: 'object', properties: {
        command: { type: 'string', description: 'One executable name or path, e.g. python3. Put flags and operands in args. For shell syntax explicitly select an installed shell.' },
        args: { type: 'array', items: { type: 'string' }, description: 'Separate arguments, e.g. ["-c", "print(1)"]. With command="bash", ["-lc", "..."] explicitly runs shell syntax.' }, cwd: { type: 'string' },
        timeout: { type: 'integer', minimum: 1, maximum: 900000, description: 'Fixed process lifetime in milliseconds. Values above 30000 require yield_time_ms.' },
        yield_time_ms: { type: 'integer', minimum: 0, maximum: 30000, description: 'Include this field (0 is valid) to create a session. Maximum wait is 30000; timeout sets the separate process lifetime.' },
      }, required: ['command'], additionalProperties: false }, output: { type: 'object' },
    },
    execute(args, call) { validateInput(exec.definition, args); return processes.exec(args as Command, call) },
  }
  const stdin: Tool = {
    definition: {
      name: 'write_stdin',
      description: 'Write exact characters to a computer process session and read bounded output after its cursor. No newline is added. Omit chars to observe; end closes stdin; terminate stops the process tree. Pass the previous cursor as after; replaying a cursor re-reads output without consuming it. Cancelling a wait leaves the host-owned process running until its original deadline. A session is unavailable after host restart; never infer success or repeat an uncertain command.',
      input: { type: 'object', properties: {
        session_id: { type: 'string' }, chars: { type: 'string' }, end: { type: 'boolean' }, terminate: { type: 'boolean' },
        after: { type: 'integer', minimum: 0 }, yield_time_ms: { type: 'integer', minimum: 0, maximum: 30000 },
      }, required: ['session_id'], additionalProperties: false }, output: { type: 'object' },
    },
    execute(args, call) { validateInput(stdin.definition, args); return processes.write(args as Input, call) },
  }
  return [exec, stdin]
}

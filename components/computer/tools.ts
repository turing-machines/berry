import type { Tool } from '../../machine/control/tool.ts'
import { validateInput, type Schema } from '../../machine/control/tool-definition.ts'
import { Processes, type Command, type Input } from './processes.ts'
import { workspacePath } from '../../adapters/workspace/workspace.ts'
import {environmentSchema} from '../../adapters/secrets/environment.ts'

export const commandPort = { input: false, output: true, limits: { messages: 4096, bytes: 1048576, pending: 1 } }

const waitSchema: Schema = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER,
  description: `Maximum requested wait for this response in milliseconds, not the process lifetime. The host returns within ${Processes.maxWait} ms even when a larger wait is requested. Omit for the default wait. A running result is normal: continue observing the returned session_id and cursor without resending chars or restarting the command.` }

export const commandProperties: Readonly<Record<string, Schema>> = {
  environment: environmentSchema,
  command: {type: 'string', description: 'One executable name or path. Put flags and operands in args. No implicit shell; explicitly select an installed shell for shell syntax.'},
  args: {type: 'array', items: {type: 'string'}, description: 'Arguments after the executable; never include the command again. For command="node", use ["script.js"] or ["-e", "JavaScript"]. For command="bash", ["-lc", "..."] explicitly runs shell syntax.'},
  cwd: {...workspacePath, description: workspacePath.description + ' Omit cwd or pass an empty string to use the root.'},
}

export function processTools(installation: string, processes: Processes): readonly Tool[] {
  const exec: Tool = {
    definition: {
      name: `${installation}.exec`, title: 'Execute',
      description: `Run an executable with an argument array in the workspace. Execution platform: ${processes.platform}. Node runtime: ${JSON.stringify(processes.runtime)}. Use that executable with args:["-e","JavaScript"] or a script path; the configured environment must supply it. ${processes.description} cwd defaults to the workspace root; it may be relative to that root or absolute within it. No implicit shell. Without yield_time_ms, stdin closes; commands with timeout above 30000 return a session_id after at most 1000 ms. Explicit yield_time_ms also creates a session and keeps stdin open and runs until exit, termination, its fixed timeout, output limit or host shutdown. Sessions share this computer. Inspect exitCode to judge success.`,
      input: { type: 'object', properties: {
        ...commandProperties,
        timeout: { type: 'integer', minimum: 1, maximum: 900000, description: `Fixed process lifetime in milliseconds. Values above 30000 return a session_id automatically; use ${installation}.write_stdin to observe completion.` },
        yield_time_ms: { ...waitSchema, description: `Include this field (0 is valid) to create an interactive session. ${waitSchema.description}` },
      }, required: ['command'], additionalProperties: false }, output: { type: 'object' },
    },
    execute(args, call) { validateInput(exec.definition, args); return processes.exec(args as Command, call) },
    release: callId => processes.release(callId),
  }
  const stdin: Tool = {
    definition: {
      name: `${installation}.write_stdin`, title: 'Process input and output',
      description: 'Write exact characters to a computer process session and read bounded output after its cursor. No newline is added. Omit chars to observe; end closes stdin; terminate stops the process tree. Pass the previous cursor as after; replaying a cursor re-reads output without consuming it. Cancelling a wait leaves the owned process running until its original deadline. Configured persistent hosts authenticate the original process owner after backend restart; they never relaunch it or replay input. A missing owner leaves retained output with uncertain state. Never infer success or repeat an uncertain command. Completed journals may eventually be evicted; History retains accepted observations.',
      input: { type: 'object', properties: {
        session_id: { type: 'string', description: 'Exact session_id from the original exec response. Keep using this session until it exits; a process ID or service ID is not a session ID.' }, chars: { type: 'string', description: 'Exact text to write once, including any required newline. Omit to poll without sending input again. Repeating a previous write can repeat application effects.' }, end: { type: 'boolean', description: 'True closes stdin after this write. Use only when the process should receive end-of-input; ordinary polling does not require it.' }, terminate: { type: 'boolean', description: 'True requests termination of the owned process tree. This stops work rather than merely ending the observation wait.' },
        after: { type: 'integer', minimum: 0, description: 'Copy the previous result cursor to read subsequent output. An earlier cursor replays retained output; it does not rerun the command. Continue while more is true to avoid treating a partial output window as complete.' }, yield_time_ms: waitSchema,
      }, required: ['session_id'], additionalProperties: false }, output: { type: 'object' },
    },
    execute(args, call) { validateInput(stdin.definition, args); return processes.write(args as Input, call) },
  }
  return [exec, stdin]
}

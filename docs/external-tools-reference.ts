import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {archiveBindings} from '../adapters/archive/bindings.ts'
import {commandContract, processInputContract} from '../adapters/computer/process-contract.ts'
import {pdfBindings} from '../adapters/pdf/bindings.ts'
import {sandboxOperations} from '../adapters/sandbox/operations.ts'
import type {ContractDefinition} from '../runtime/linking/contract.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {Facilities} from '../host/facilities.ts'
import {packageOperations} from '../host/package-operations.ts'
import {runtimeSettings} from '../host/runtime-operations.ts'
import {terminalOperations} from '../host/terminal-operations.ts'
import {workspaceTools} from '../host/workspace-tools.ts'
import {toolsTable} from './tools-reference.ts'

export const externalToolContracts = 'external-tool-contracts.json'

type Section = readonly [string, string | undefined, readonly (ContractDefinition & {id: string})[]]

export async function externalToolsReference(publicDirectory: string) {
  const unavailable = () => {throw new Error('Reference only')}
  const sections: readonly Section[] = [
    ['Workspace files',
      'Use `files_list` to browse a directory and join each entry name to the returned path. A `files_search` match already contains the path for `files_read_text` (default window: 200 lines). Set `regex: true` for JS regular expressions such as `a|b`; single-file content searches also return `version`. Keep `query`, `mode` and `regex` unchanged across cursor pages, pass `next` as `cursor` even on an empty page, and check `skipped` until `next` is `null`. For `files_edit`, send a versioned multi-file patch (`*** Begin Patch` … `*** Update File: <path> <version>` … `*** End Patch`) applied atomically. [Berry Shell](/shell)',
      workspaceTools(new Workspace(publicDirectory)).map(([, binding]) => binding)],
    ['Computer',
      'For a command with a final result, pass `command` and separate `args` to `computer_exec`. For a process that needs stdin or runs as a background server, set `yield_time_ms` and continue through `computer_write_stdin` with the returned `process_id` and `after` set to the last `cursor` (or `until: "exit"` to wait for completion). [Execution environments](/sandboxes#where-commands-run)',
      [commandContract, processInputContract]],
    ['Interactive terminals',
      'A shared interactive PTY screen uses `terminal_list`, `terminal_open`, `terminal_read`, `terminal_type` and `terminal_close`. Pass literal `chars` and/or named `keys` rather than raw escape sequences. When `held` is `true`, the operator holds input focus and the agent cannot type until focus is released. [Documents and terminals](/shell#documents-and-terminals)',
      terminalOperations({terminals: () => undefined, requireGrant: async () => {}}).map(([, binding]) => binding)],
    ['Package management',
      'Use `package_list` and `package_read` to find an installed entry and inspect its input schemas. `package_run` starts a separate session and returns `sessionId` and, when available, a private web `url`. Follow the run with [`session_read` or `session_wait`](/tools#sessions). Use `package_deploy`, `package_history`, `package_rollback` and `package_remove` with management grants. [Manage deployments](/packages#manage-deployments)',
      packageOperations({run: async () => null} as never)],
    ['Runtime management',
      'Read or patch runtime limits and compaction settings with `runtime_config_read` and `runtime_config_update`, or inspect providers and choose default models by role with `runtime_models_list` and `runtime_models_select`. Write operations require management grants. [Runtime configuration](/configuration) · [Model defaults](/models#model-defaults-api)',
      Object.values(runtimeSettings).map(setting => setting.bind(unavailable))],
    ['Retained files and network services', undefined, Facilities.standard([]).bindings],
    ['PDF', undefined, [...pdfBindings().values()]],
    ['Archives', undefined, [...archiveBindings().values()]],
    ['Sandboxes', undefined, sandboxOperations],
  ]
  const contracts = Object.fromEntries(sections.flatMap(([, , tools]) =>
    tools.map(({id, input, output}) => [id, {input, output}])))
  await writeFile(join(publicDirectory, externalToolContracts), JSON.stringify({tools: contracts}, null, 2) + '\n')
  return [
    'The host supplies facilities and grants them to sessions. The tables and schema download use facility IDs such as `computer.exec`. In Markdown and `ctx.call(name, input)` use the tool name exposed by the host, for example `computer_exec`. Check [`operation_list`](/tools#tool-discovery) for the actual names and schemas available to your routine. [Download the schemas shown below](/' + externalToolContracts + ').',
    ...sections.flatMap(([title, intro, tools]) => [
      '## ' + title,
      ...(intro ? [intro] : []),
      toolsTable(tools.map(tool => ({
        id: tool.id, description: tool.description ?? '', input: tool.input ?? {}, output: tool.output ?? {},
      }))),
    ]),
  ].join('\n\n')
}

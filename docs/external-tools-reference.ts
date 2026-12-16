import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {archiveBindings} from '../adapters/archive/bindings.ts'
import {commandContract, processInputContract} from '../adapters/computer/process-contract.ts'
import {pdfBindings} from '../adapters/pdf/bindings.ts'
import {sandboxOperations} from '../adapters/sandbox/operations.ts'
import type {ContractDefinition} from '../runtime/linking/contract.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {Facilities} from '../host/facilities.ts'
import {workspaceTools} from '../host/workspace-tools.ts'
import {toolsTable} from './tools-reference.ts'

export const externalToolContracts = 'external-tool-contracts.json'

export async function externalToolsReference(publicDirectory: string) {
  const sections: [string, readonly (ContractDefinition & {id: string})[]][] = [
    ['Workspace files', workspaceTools(new Workspace(publicDirectory)).map(([, binding]) => binding)],
    ['Retained files and network services', Facilities.standard([]).bindings],
    ['Computer', [commandContract, processInputContract]],
    ['PDF', [...pdfBindings().values()]],
    ['Archives', [...archiveBindings().values()]],
    ['Sandboxes', sandboxOperations],
  ]
  const contracts = Object.fromEntries(sections.flatMap(([, tools]) =>
    tools.map(({id, input, output}) => [id, {input, output}])))
  await writeFile(join(publicDirectory, externalToolContracts), JSON.stringify({tools: contracts}, null, 2) + '\n')
  return [
    'The host supplies facilities and grants them to sessions. The tables and schema download use facility IDs such as `computer.exec`. In Markdown and `ctx.call(name, input)` use the tool name exposed by the host, for example `computer_exec`. Check [`operation_list`](/tools#tool-discovery) for the actual names and schemas available to your routine. [Download the schemas shown below](/' + externalToolContracts + ').',
    '## Workspace and terminals',
    'Use `files_list` to browse a directory. Join each entry name to the returned directory path. A `files_search` match already contains the path to pass to `files_read_text`. Keep the query and mode unchanged, pass `next` as `cursor` even on an empty page, and check `skipped`. Stop when `next` is null. For an edit, pass the whole-file version returned by the read. [Berry Shell](/shell)',
    'For a command with a final result, pass `command` and separate `args` to `computer_exec`. For a process that needs input, set `yield_time_ms` and use `computer_write_stdin` with the returned `process_id` and `after` set to the last `cursor`. A shared interactive screen uses `terminal_open`, `terminal_type` and `terminal_read`. [Execution environments](/sandboxes#where-commands-run)',
    '## Package management',
    'Use `package_list` and `package_read` to find an installed entry and inspect its input. `package_run` returns a `sessionId` and, for a web interface when available, a private `url`. Follow the run with [`session_read` or `session_wait`](/tools#sessions). [Manage deployments](/packages#manage-deployments)',
    ...sections.map(([title, tools]) => '## ' + title + '\n\n' + toolsTable(tools.map(tool => ({
      id: tool.id, description: tool.description ?? '', input: tool.input ?? {}, output: tool.output ?? {},
    })))),
  ].join('\n\n')
}

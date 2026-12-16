import {globalOptions} from '../utils/cli-options.ts'
import type {ParseArgsOptionsConfig} from 'node:util'

export type Option = ParseArgsOptionsConfig[string] & Readonly<{description: string; optionalValue?: true}>
export type Command = Readonly<{args?: readonly string[]; options?: readonly string[]; description: string}>
export type Commands = Readonly<Record<string, Command>>
export type Options = Readonly<Record<string, Option>>
export const defaultPackage = 'agents/shell'
export const defaultMessageCount = 20
export const defaultTimeout = 60000

export function foreground(options: ReadonlyMap<string, string>) {return options.has('--foreground') || options.has('--stdio')}

export const options: Options = {
  ...globalOptions,
  model: {type: 'string', description: 'Override the local runtime generation model for live evaluation'},
  'budget-usd': {type: 'string', description: 'Total USD limit for all agent and evaluator calls across cases and repetitions'},
  cases: {type: 'string', optionalValue: true, description: 'List case names, or run the comma-separated names supplied'},
  repetitions: {type: 'string', description: 'Number of independent trials requested per evaluation case'},
  'output-dir': {type: 'string', description: 'Create the experiment directory under this folder'},
  stdio: {type: 'boolean', description: 'Run in the foreground and serve JSON-RPC 2.0 on stdin and stdout alongside HTTP'},
  foreground: {type: 'boolean', description: 'Keep the local runtime in this terminal until it stops'},
  revision: {type: 'string', description: 'Require this revision when updating'},
  input: {type: 'string', short: 'i', description: 'Text or JSON. Use @file or - for JSON from a file or stdin'},
  files: {type: 'string', description: 'Upload files at null slots in the input, as JSON or @file: [{"at":"/file","path":"notes.txt","mediaType":"text/plain"}]'},
  output: {type: 'string', short: 'o', description: 'Write the package archive to a new file'},
  timeout: {type: 'string', description: 'Deadline in milliseconds'},
  ancestors: {type: 'boolean', description: 'Include the shared history up to each fork, with the original call and thread IDs'},
  published: {type: 'boolean', description: 'Show only published child thread activity'},
  thread: {type: 'string', description: 'Select this published child thread in the session'},
  'request-id': {type: 'string', description: 'Use the same identity to recover an accepted request'},
  background: {type: 'boolean', short: 'b', description: 'Start the session in the background and print its short ID. Use --json for the full ID'},
  all: {type: 'boolean', description: 'Stop all active sessions on the selected runtime'},
  status: {type: 'string', description: 'Filter sessions by execution status, such as running or waiting-for-input'},
  sort: {type: 'string', description: 'Order sessions by updated (default) or created, newest first'},
  since: {type: 'string', description: 'Sessions created since a UTC timestamp or a duration such as 1h'},
  title: {type: 'string', description: 'Give the session a title'},
  persist: {type: 'boolean', short: 'p', description: 'Keep session state and history after completion and across runtime restarts'},
  'record-workspace': {type: 'boolean', description: 'Save the session and record its entire workspace, including hidden files, for isolated forks'},
  'call-only': {type: 'boolean', description: 'Repeat just the selected call with its recorded input and State'},
  binding: {type: 'string', description: 'Select the replacement entry by name or deploy it from a package path'},
  'allow-effects': {type: 'boolean', description: 'Permit fresh execution of bindings that may have external effects'},
  'include-input': {type: 'boolean', description: 'Include accepted input in the event stream'},
  after: {type: 'string', description: 'Continue after a page cursor or session history position'},
  tail: {type: 'string', description: 'Start with the last N port messages. Use 0 for live events only.'},
  from: {type: 'string', description: 'Start at this recorded history position, inclusive'},
  last: {type: 'string', description: `Show the last N messages (default ${defaultMessageCount})`},
  limit: {type: 'string', description: 'Maximum items per page (1–100, default 25)'},
  'no-pager': {type: 'boolean', description: 'Print one page and exit without opening the viewer'},
  'key-stdin': {type: 'boolean', description: 'Read and save the selected provider credential from standard input'},
  provider: {type: 'string', description: 'Connect a provider or filter its model offers'},
  'client-origin': {type: 'string', description: 'Allow browser requests from this exact origin on the local runtime'},
  port: {type: 'string', description: 'Listen on this local port (0 selects a free port)'},
  export: {type: 'string', description: 'Select a named package entry'},
  store: {type: 'string', description: 'Use this SQLite file for durable sessions'},
  workspace: {type: 'string', description: 'Select a local directory for workspace tools and file transfers'},
}
const sourceCommands: Commands = {
  '<routine>': {options: ['input', 'files', 'timeout'], description: 'Execute a local Markdown routine or a self-contained file#function'},
  init: {args: ['[directory]'], description: 'Create a package and agent source in the current or specified directory'},
  check: {args: ['[source]'], description: 'Validate the package manifest and pack source without running it'},
  build: {args: ['[source]'], options: ['output'], description: 'Pack source into dist/<name>.tgz by default'},
  update: {options: ['timeout'], description: 'Update the installed Berry runtime and CLI'},
}
export const runtimeCommands: Commands = {
  'runtime config': {options: ['timeout', 'input', 'revision'], description: 'Show the running configuration or apply a partial JSON config object.'},
  'runtime models': {args: ['[kind]', '[model]'], options: ['timeout', 'provider', 'key-stdin'], description: 'Manage providers or choose a default model by kind and model ID.'},
  'runtime secret set': {args: ['<name>'], options: ['timeout'], description: 'Set a runtime environment variable from a hidden prompt or stdin.'},
  'runtime secret remove': {args: ['<name>'], options: ['timeout'], description: 'Remove a runtime environment variable.'},
  run: {args: ['<project-or-entry>'], options: ['timeout', 'workspace', 'export', 'input', 'files', 'request-id', 'persist', 'record-workspace', 'title', 'background'], description: 'Start a session and open its interface. Use --export to select a named routine.'},
  'session start': {args: ['<binding>'], options: ['timeout', 'input', 'files', 'request-id', 'persist', 'record-workspace', 'title'], description: 'Start an installed binding and return its admission receipt'},
  'session fork': {args: ['<session>'], options: ['timeout', 'from', 'call-only', 'binding', 'export', 'allow-effects', 'request-id', 'title'], description: 'Branch a saved session at a committed history position. Supply --from <position>.'},
  'session events': {args: ['<session>'], options: ['timeout', 'after', 'tail', 'include-input'], description: 'Stream ordered session events until execution ends'},
  'session input close': {args: ['<session>'], options: ['timeout'], description: 'Close the input port'},
  'session child stop': {args: ['<session>', '<call>'], options: ['timeout'], description: 'Stop the specified current child call'},
  'history value': {args: ['<session>', '<position>', '<ref>'], options: ['timeout'], description: 'Read the value published at a history position'},
  'history file': {args: ['<session>', '<position>', '<ref>', '<destination>'], options: ['timeout'], description: 'Save the published file bytes to a new local file'},
  'session list': {options: ['timeout', 'limit', 'after', 'status', 'since', 'sort', 'no-pager'], description: 'List recent sessions. Scroll with arrows or Space and quit with q. Use --json for full IDs and the next cursor'},
  'session manage': {options: ['timeout'], description: 'Open the live session manager to inspect, open, stop or delete sessions'},
  'session rename': {args: ['<session>', '<title>'], options: ['timeout'], description: 'Set the session title'},
  'session read': {args: ['<session>'], options: ['timeout'], description: 'Read the current session state'},
  'history entries': {args: ['<session>'], options: ['timeout', 'limit', 'after', 'from', 'published', 'ancestors'], description: 'Read a page of recorded history entries'},
  'session messages': {args: ['<session>'], options: ['timeout', 'last'], description: 'Read recent messages from a saved session, oldest first'},
  'history search': {args: ['<session>', '<text>'], options: ['timeout'], description: 'Find original text and positions in saved history entries'},
  'session export': {args: ['<session>', '<file>'], options: ['timeout'], description: 'Write public history entries to a new JSON text sequence file'},
  'session open': {args: ['<session>'], options: ['timeout', 'after', 'thread'], description: 'Open the agent terminal or web interface, or interact through text. Leave the terminal viewer with Ctrl+] or text mode with Ctrl+D. --thread and --after open recorded events.'},
  'session delete': {args: ['<session>'], options: ['timeout'], description: 'Delete a session and its saved history, stopping active work'},
  'session input write': {args: ['<session>'], options: ['timeout', 'input', 'files', 'request-id', 'thread'], description: 'Send one message and confirm acceptance'},
  'session stop': {args: ['[session]'], options: ['timeout', 'all'], description: 'Stop one session by ID or use --all to stop every active session'},
}

export const localHostOptions = ['port', 'store', 'workspace', 'client-origin']

export const commands: Commands = {
  ...sourceCommands,
  ...runtimeCommands,
  'eval': {args: ['[package]'], options: ['cases', 'timeout', 'repetitions', 'provider', 'model', 'budget-usd', 'output-dir'], description: 'Evaluate an agent package (default: current directory) or list its cases with --cases'},
  'eval compare': {args: ['<baseline-report>', '<candidate-report>'], description: 'Compare observed case outcomes in two retained package reports'},
  'runtime list': {description: 'List the local runtime and the selected server'},
  'runtime current': {description: 'Show the runtime this project uses. Defaults to local and works offline.'},
  'runtime use': {args: ['[local|id|url]'], description: 'Choose Local or your own runtime by URL or listed ID. Berry Cloud is unavailable (TBA).'},
  deploy: {args: ['[source]'], options: ['timeout'], description: 'Deploy a source package to the selected runtime'},
  'runtime start': {args: ['[local-project]'], options: [...localHostOptions, 'foreground', 'stdio', 'timeout'], description: 'Start the local runtime'},
  'runtime stop': {options: ['timeout'], description: 'Stop the local runtime and retain its data'},
}

export const groups: Readonly<Record<string, string>> = {
  runtime: 'Run locally or on your own server. Berry Cloud (TBA)',
  session: 'Read and control sessions',
  history: 'Read retained history',
}

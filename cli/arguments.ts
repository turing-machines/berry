import {groups, type Commands, type Options} from './help.ts'
import {basename} from 'node:path'
import {parseArgs} from 'node:util'
import {createReadStream} from 'node:fs'
import {addAbortSignal} from 'node:stream'
import {globalOptions} from '../utils/cli-options.ts'
import type {Value} from '../runtime/memory/value.ts'
import {decodeUtf8} from '../utils/utf8.ts'
import {tableRow} from './terminal-table.ts'

export type Invocation = Readonly<{command: string; args: readonly string[]; options: ReadonlyMap<string, string>}>

export class UsageError extends Error {
  constructor(message: string) {super(message); this.name = 'UsageError'}
}

const inputBytes = 8 * 1024 * 1024
const inputLimitMessage = `Input exceeds the invocation byte limit. Reduce it to ${inputBytes} bytes or less.`

function parseInput(source: string, name: string, inlineText = false): Value {
  try {return JSON.parse(source) as Value}
  catch {
    // Inline messages may be plain text. A JSON opener still signals structured input.
    if (inlineText && !/^\s*[[{"]/.test(source)) return source
    throw new UsageError(name + ' must contain valid JSON. Use double quotes for JSON strings and property names, or pass a JSON file with ' + name + ' @file.json.')
  }
}

export async function argumentValue(options: ReadonlyMap<string, string>, name: '--input' | '--files', signal: AbortSignal, piped = false): Promise<Value | undefined> {
  const argument = options.get(name)
  if (argument === undefined && (!piped || process.stdin.isTTY || options.get('--files') === '-')) return
  if (argument !== undefined && argument !== '-' && !argument.startsWith('@')) {
    if (Buffer.byteLength(argument) > inputBytes) throw new UsageError(inputLimitMessage)
    return parseInput(argument, name, name === '--input')
  }
  const path = argument?.startsWith('@') ? argument.slice(1) : undefined
  try {
    signal.throwIfAborted()
    const stream = path === undefined ? addAbortSignal(signal, process.stdin) : createReadStream(path, {signal})
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of stream) {
      size += chunk.length
      if (size > inputBytes) throw new UsageError(inputLimitMessage)
      chunks.push(chunk)
    }
    signal.throwIfAborted()
    const text = decodeUtf8(Buffer.concat(chunks, size))
    return argument === undefined ? text : parseInput(text, name)
  } catch (error) {
    signal.throwIfAborted()
    if (path === undefined || error instanceof UsageError) throw error
    throw new UsageError('Cannot read the JSON file ' + path + '. Check the path, read permissions and UTF-8 encoding, then run again.')
  }
}

export function readArguments(args: string[], definitions: Options): Map<string, string> {
  try {
    // Node requires a value for string options. Encode an omitted optional
    // value inline so the next flag and arguments after -- retain their meaning.
    const end = args.indexOf('--')
    const input = args.map((arg, i) => (end < 0 || i < end) && arg.startsWith('--') && definitions[arg.slice(2)]?.optionalValue
      && (args[i + 1] === undefined || args[i + 1]!.startsWith('-')) ? arg + '=' : arg)
    const parsed = parseArgs({args: input, options: definitions, allowPositionals: true, tokens: true})
    const options = new Map<string, string>()
    for (const token of parsed.tokens) {
      if (token.kind !== 'option') continue
      const name = '--' + token.name
      if (options.has(name)) throw new UsageError('Duplicate option: ' + name)
      options.set(name, token.value ?? 'true')
    }
    args.splice(0, args.length, ...parsed.positionals)
    return options
  } catch (error) {
    if (error instanceof UsageError) throw error
    throw new UsageError((error as Error).message)
  }
}

export function help(commands: Commands, definitions: Options, command = ''): string {
  const selected = commands[command], names = Object.keys(commands).filter(name => !command || name.startsWith(command + ' '))
  const listed = command ? names : [...names.filter(name => !name.includes(' ')), ...Object.keys(groups)]
  const options = [...new Set([...Object.keys(globalOptions), ...selected?.options ?? []])]
  const line = (name: string, description: string) => '  ' + tableRow([name, description], [33])
  return 'Usage: berry ' + (selected ? [command, ...selected.args ?? [], '[options]'].join(' ') : (command ? command + ' ' : '') + '<command> [options]')
    + (command ? '' : '\nRun berry without arguments in a terminal to open Shell.')
    + '\n\n' + (selected ? selected.description : listed.map(name => line(name, commands[name]?.description ?? groups[name]!)).join('\n'))
    + '\n\nOptions:\n' + options.map(name => {
      const option = definitions[name]!
      return line((option.short ? '-' + option.short + ', ' : '') + '--' + name + (option.optionalValue ? ' [value]' : option.type === 'string' ? ' <value>' : ''), option.description)
    }).join('\n') + '\n\nUse berry help <command> for details. Use --json for scripts.\n'
}

export const hasFunctionRef = (name: string) => /^[^#]+\.(?:ts|mts|mjs|js|cjs|py)#[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)

export async function readCommand(input: readonly string[], commands: Commands, definitions: Options, version: () => Promise<string>): Promise<Invocation | undefined> {
  const args = [...input], options = readArguments(args, definitions)
  if (options.has('--version')) {console.log(await version()); return}
  const requestedHelp = options.has('--help') || args[0] === 'help'
  if (args[0] === 'help') args.shift()
  const source = args[0] && (args[0].endsWith('.md') || hasFunctionRef(basename(args[0])))
  const name = source ? '<routine>' : Object.keys(commands).filter(name => name !== '<routine>' && name.split(' ').every((word, index) => args[index] === word))
    .sort((a, b) => b.length - a.length)[0]
  const command = name ?? args.join(' ')
  if (requestedHelp || !args.length || !name && Object.keys(commands).some(name => name.startsWith(command + ' '))) {
    if (command && !commands[command] && !Object.keys(commands).some(name => name.startsWith(command + ' ')))
      throw new UsageError('Unknown command: ' + command + '\nRun berry --help to see available commands.')
    console.log(help(commands, definitions, command)); return
  }
  if (!name) {
    const group = args[0] && Object.hasOwn(groups, args[0]) ? args[0] : undefined
    const unknown = group ? args.slice(0, 2).join(' ') : args[0]
    if (commands[unknown + 's']) throw new UsageError('Unknown command: ' + unknown + '\nDid you mean berry ' + unknown + 's?')
    throw new UsageError('Unknown command: ' + unknown + '\nRun berry ' + (group ? group + ' ' : '') + '--help to see available commands.')
  }
  const operands = args.slice(name.split(' ').length)
  const selected = commands[name]!, parameters = selected.args ?? []
  const hint = source ? '\nRun berry --help for usage.' : '\nRun berry ' + name + ' --help for usage.'
  const allowed = new Set([...Object.keys(globalOptions), ...selected.options ?? []])
  for (const key of options.keys()) if (!allowed.has(key.slice(2)))
    throw new UsageError('Unsupported option for ' + name + ': ' + key + hint)
  if (operands.length < parameters.filter(name => name.startsWith('<')).length || operands.length > parameters.length)
    throw new UsageError('Expected: berry ' + [name, ...parameters].join(' ') + hint)
  if (options.get('--input') === '-' && options.get('--files') === '-') throw new UsageError('Only one of --input and --files can read stdin.')
  return {command: name, args: source ? args : operands, options}
}

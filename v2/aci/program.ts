import { BLOB, MESSAGE, type Block } from '../core/block.ts'
import type { Fault } from '../core/fault.ts'
import { decodeMessage } from '../core/message.ts'

export type Execution =
  | Readonly<{ kind: 'llm' }>
  | Readonly<{ kind: 'computer'; text?: string }>
  | Readonly<{ kind: 'invalid'; fault: Fault }>

const LLM = Object.freeze({ kind: 'llm' } as const)
const BLOB_PROGRAM = Object.freeze({ kind: 'computer' } as const)

export function projectExecution(block: Block): Execution {
  if (block.type === BLOB) return BLOB_PROGRAM
  if (block.type !== MESSAGE) return invalid('block_not_executable')
  const message = decodeMessage(block.payload)
  if (message.role !== 'system' && message.role !== 'user' && message.role !== 'assistant') {
    return invalid('block_not_executable')
  }
  if (message.parts.length !== 1 || message.parts[0]?.kind !== 'text') return LLM
  return projectText(message.parts[0].text)
}

export function projectText(text: string): Execution {
  if (text.startsWith('#!')) return computer(text)

  const source = outerBlankLines(text)
  const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const programs: string[] = []
  for (let index = 0; index < lines.length;) {
    const opening = fence(stripEnd(lines[index]!))
    if (opening === undefined) {
      index += 1
      continue
    }
    let closing = index + 1
    while (closing < lines.length && !isClosing(stripEnd(lines[closing]!), opening)) closing += 1
    const body = lines.slice(index + 1, closing).join('')
    if (closing === lines.length) {
      if (body.startsWith('#!') || programs.length > 0) return invalid('malformed_program')
      return LLM
    }
    if (body.startsWith('#!')) programs.push(body)
    index = closing + 1
  }
  if (programs.length > 1) return invalid('malformed_program')
  return programs[0] === undefined ? LLM : computer(programs[0])
}

function outerBlankLines(text: string): string {
  return text.replace(/^(?:[\t ]*\r?\n)+/, '').replace(/(?:\r?\n[\t ]*)+$/, '\n')
}

function fence(line: string): Readonly<{ character: '`' | '~'; length: number }> | undefined {
  const match = /^(`{3,}|~{3,})(.*)$/.exec(line)
  if (match === null) return undefined
  const marker = match[1]!
  const info = match[2]!
  if (marker[0] === '`' && info.includes('`')) return undefined
  return Object.freeze({ character: marker[0] as '`' | '~', length: marker.length })
}

function isClosing(line: string, opening: Readonly<{ character: '`' | '~'; length: number }>): boolean {
  const marker = line.trimEnd()
  return marker.length >= opening.length
    && [...marker].every((character) => character === opening.character)
}

function stripEnd(line: string): string {
  return line.endsWith('\n') ? line.slice(0, line.endsWith('\r\n') ? -2 : -1) : line
}

function computer(text: string): Execution {
  return Object.freeze({ kind: 'computer', text })
}

function invalid(code: string): Execution {
  return Object.freeze({ kind: 'invalid', fault: Object.freeze({ code }) })
}

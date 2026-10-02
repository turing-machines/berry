import { createHash } from 'node:crypto'
import {jsonCodec} from './json.ts'
export type {Json} from './json.ts'

export const {encode, immutable, parse} = jsonCodec()

export function digest(text: string): string {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`
}

export function address(value: unknown): string {
  return digest(encode(value))
}

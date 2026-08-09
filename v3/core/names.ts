import { fault } from "./fault.ts"
import type { Opaque } from "./codec.ts"

/**
 * Identity domains (§3): opaque in implementation, converted from strings
 * only by these validating boundary constructors. Casts between identity
 * domains are forbidden.
 */
export type RefName = Opaque<string, "RefName">
export type HeadName = Opaque<string, "HeadName">
export type ToolName = Opaque<string, "ToolName">
export type BindingKey = Opaque<string, "BindingKey">
export type BlockType = Opaque<string, "BlockType">

/** Slash-separated path names: no empty, leading or trailing segment. */
const PATH_NAME = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/
const PATH_NAME_SHAPE = "segments of [A-Za-z0-9._-] separated by single slashes"
const MAX_PATH_NAME = 256

const FLAT_NAME = /^[a-z][a-z0-9_-]*$/
const FLAT_NAME_SHAPE = "lowercase [a-z0-9_-], starting with a letter"
const MAX_FLAT_NAME = 128

const parsePathName = (text: string, code: string): string => {
  if (typeof text !== "string" || text.length === 0 || text.length > MAX_PATH_NAME || !PATH_NAME.test(text)) {
    throw fault(code, {
      expected: PATH_NAME_SHAPE,
      observed: typeof text === "string" ? text.slice(0, 80) : typeof text,
    })
  }
  return text
}

const parseFlatName = (text: string, code: string): string => {
  if (typeof text !== "string" || text.length === 0 || text.length > MAX_FLAT_NAME || !FLAT_NAME.test(text)) {
    throw fault(code, {
      expected: FLAT_NAME_SHAPE,
      observed: typeof text === "string" ? text.slice(0, 80) : typeof text,
    })
  }
  return text
}

export const refNameFrom = (text: string): RefName => parsePathName(text, "ref_name_invalid") as RefName

export const headNameFrom = (text: string): HeadName => parsePathName(text, "head_name_invalid") as HeadName

export const bindingKeyFrom = (text: string): BindingKey => parsePathName(text, "binding_key_invalid") as BindingKey

export const toolNameFrom = (text: string): ToolName => parseFlatName(text, "tool_name_invalid") as ToolName

export const blockTypeFrom = (text: string): BlockType => parseFlatName(text, "block_type_invalid") as BlockType

/** The `sys_*` namespace is reserved for systools (§9). */
export const SYSTOOL_PREFIX = "sys_"

export const isSystoolName = (name: ToolName): boolean => name.startsWith(SYSTOOL_PREFIX)

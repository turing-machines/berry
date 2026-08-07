import { readdir, readFile } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { projectText } from '../aci/program.ts'
import { bindingKey, toolName } from '../core/block.ts'
import { compareUtf8, isRecord, jsonObject, parseJson } from '../core/codec.ts'
import { invariant } from '../core/fault.ts'
import type { BootPrefix, BootTool } from '../machine/machine.ts'

export type SeedImage = Readonly<{
  identity: string
  prefix: readonly BootPrefix[]
  tools: readonly BootTool[]
}>

export const defaultSeed = resolve(dirname(fileURLToPath(import.meta.url)), '../seed')

export async function loadSeed(root = defaultSeed): Promise<SeedImage> {
  const base = resolve(root)
  const identity = await text(join(base, 'identity.md'))
  invariant(identity.trim().length > 0, 'empty_seed_identity')

  const prefix = [
    ...await instructionFiles(join(base, 'instructions')),
    ...await skillFiles(join(base, 'skills')),
  ].sort((left, right) => compareUtf8(left.key, right.key))
  const keys = new Set<string>()
  for (const entry of prefix) {
    invariant(!keys.has(entry.key), 'duplicate_seed_prefix', entry.key)
    keys.add(entry.key)
  }

  const tools = await toolFiles(join(base, 'tools'))
  return Object.freeze({ identity, prefix: Object.freeze(prefix), tools })
}

async function instructionFiles(root: string): Promise<BootPrefix[]> {
  const files = await walk(root)
  return Promise.all(files.map(async (file) => {
    invariant(extname(file) === '.md', 'invalid_seed_instruction', file)
    const name = slash(relative(root, file).slice(0, -3))
    invariant(name.length > 0, 'invalid_seed_instruction', file)
    const content = await text(file)
    invariant(content.trim().length > 0, 'empty_seed_instruction', name)
    return Object.freeze({ key: bindingKey(`prefix/${name}`), text: content })
  }))
}

async function skillFiles(root: string): Promise<BootPrefix[]> {
  const entries = await directories(root)
  return Promise.all(entries.map(async (name) => {
    const folder = join(root, name)
    const files = await walk(folder)
    invariant(files.length === 1 && relative(folder, files[0]!) === 'SKILL.md', 'invalid_seed_skill', name)
    const content = await text(files[0]!)
    invariant(content.trim().length > 0, 'empty_seed_skill', name)
    return Object.freeze({ key: bindingKey(`prefix/skills/${name}`), text: content })
  }))
}

async function toolFiles(root: string): Promise<BootTool[]> {
  const entries = await directories(root)
  return Promise.all(entries.map(async (name) => {
    const folder = join(root, name)
    const files = await walk(folder)
    const metadataFile = join(folder, 'schema.json')
    const mainFile = join(folder, 'main')
    invariant(files.length === 2 && files.includes(metadataFile) && files.includes(mainFile), 'invalid_seed_tool_files', name)
    const metadata = parseJson(await text(metadataFile))
    invariant(isRecord(metadata), 'invalid_seed_tool', name)
    const fields = Object.keys(metadata).sort(compareUtf8)
    invariant(fields.length === 2 && fields[0] === 'description' && fields[1] === 'input', 'invalid_seed_tool', name)
    invariant(typeof metadata.description === 'string' && metadata.description.length > 0, 'invalid_seed_tool', name)
    invariant(isRecord(metadata.input), 'invalid_seed_tool', name)
    const implementation = await text(mainFile)
    invariant(implementation.length > 0, 'empty_seed_tool_implementation', name)
    invariant(projectText(implementation).kind !== 'invalid', 'invalid_seed_tool_implementation', name)
    return Object.freeze({
      name: toolName(name),
      description: metadata.description,
      input: jsonObject(metadata.input),
      body: implementation,
    })
  }))
}

async function directories(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true })
  invariant(entries.every((entry) => entry.isDirectory()), 'invalid_seed_directory', root)
  return entries.map((entry) => entry.name).sort(compareUtf8)
}

async function walk(root: string): Promise<string[]> {
  const output: string[] = []
  for (const entry of (await readdir(root, { withFileTypes: true })).sort((left, right) => compareUtf8(left.name, right.name))) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) output.push(...await walk(path))
    else {
      invariant(entry.isFile(), 'invalid_seed_file', path)
      output.push(path)
    }
  }
  return output
}

async function text(path: string): Promise<string> {
  return readFile(path, 'utf8')
}

function slash(path: string): string {
  return sep === '/' ? path : path.split(sep).join('/')
}

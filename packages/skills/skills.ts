import {readdir, readFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'

const DEFAULT_ROOTS = ['.agents/skills', '.claude/skills'] as const
const ALLOWED_KEYS = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'])
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const BUILTIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), 'skills')

type ParsedSkill = Readonly<{
  valid: boolean
  name?: string
  description?: string
  issues: readonly string[]
}>

function cleanRelPath(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('\\')) return null
  const segs = trimmed.split('/')
  if (segs.some(s => !s || s === '.' || s === '..')) return null
  return segs.join('/')
}

function parseAndValidateSkill(path: string, text: string): ParsedSkill {
  const issues: string[] = []
  const m = FRONTMATTER.exec(text)
  if (!m) return {valid: false, issues: [`${path}: expected SKILL.md YAML frontmatter`]}
  const fields: Record<string, string | Record<string, string>> = Object.create(null)
  const lines = m[1]!.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (!line.trim() || /^\s*#/.test(line)) continue
    const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line)
    if (!kv) {issues.push(`${path}: invalid YAML line "${line.trim()}"`); continue}
    const key = kv[1]!
    if (!ALLOWED_KEYS.has(key)) {issues.push(`${path}: unsupported frontmatter field "${key}"`); continue}
    let val = kv[2]!.trim()
    if (key === 'metadata' && !val) {
      const map: Record<string, string> = Object.create(null)
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1]!)) {
        const sub = /^\s+([a-zA-Z0-9_.-]+):\s*(.*)$/.exec(lines[++i]!)
        if (!sub) {issues.push(`${path}: invalid metadata entry`); continue}
        let v = sub[2]!.trim()
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
        map[sub[1]!] = v
      }
      fields[key] = map
      continue
    }
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    } else if (val === '|' || val === '>') {
      const block: string[] = []
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1]!)) block.push(lines[++i]!.trim())
      val = block.join(val === '>' ? ' ' : '\n')
    }
    fields[key] = val
  }
  const name = typeof fields.name === 'string' ? fields.name : undefined
  const description = typeof fields.description === 'string' ? fields.description : undefined
  if (!name || name.length > 64 || !NAME_RE.test(name)) {
    issues.push(`${path}: name must be 1–64 lowercase alphanumeric/hyphen characters`)
  }
  if (!description || !description.trim() || description.length > 1024) {
    issues.push(`${path}: description must be a non-empty string up to 1024 characters`)
  }
  if (typeof fields.compatibility === 'string' && fields.compatibility.length > 500) {
    issues.push(`${path}: compatibility exceeds 500 characters`)
  }
  const parent = path.split('/').at(-2)
  if (name && parent !== undefined && parent !== name) {
    issues.push(`${path}: skill name "${name}" must match parent directory "${parent}"`)
  }
  return {
    valid: issues.length === 0,
    ...(name !== undefined && {name}),
    ...(description !== undefined && {description}),
    issues,
  }
}

async function listFilesRecursive(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  const entries = await readdir(dir, {withFileTypes: true}).catch(() => [])
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...await listFilesRecursive(join(dir, entry.name), rel))
    else if (entry.isFile()) out.push(rel)
  }
  return out.sort()
}

async function listBuiltinSkills() {
  const out: Array<{name: string; description: string; source: 'builtin'; files: string[]}> = []
  const entries = await readdir(BUILTIN_ROOT, {withFileTypes: true}).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const dir = join(BUILTIN_ROOT, entry.name)
    let raw: string
    try {raw = await readFile(join(dir, 'SKILL.md'), 'utf8')}
    catch {continue}
    const parsed = parseAndValidateSkill(`${entry.name}/SKILL.md`, raw)
    if (!parsed.valid || !parsed.name || !parsed.description) continue
    const files = (await listFilesRecursive(dir)).filter(p => p !== 'SKILL.md')
    out.push({name: parsed.name, description: parsed.description, source: 'builtin', files})
  }
  return out
}

async function readBuiltinSkill(name: string, topic: string) {
  const dir = join(BUILTIN_ROOT, name)
  const files = await listFilesRecursive(dir)
  if (!files.includes('SKILL.md')) return
  const available = files.filter(p => p !== 'SKILL.md')
  const chosen = [topic, 'references/' + topic + '.md', 'references/' + topic].find(path => files.includes(path))
  if (!chosen) throw new Error(`Unknown topic "${topic}" for skill "${name}". Available files: ${available.join(', ') || 'SKILL.md'}`)
  return {name, source: 'builtin' as const, path: name + '/' + chosen, files: available, content: await readFile(join(dir, chosen), 'utf8')}
}

async function readSkillFile(ctx: any, path: string, headerOnly: boolean): Promise<string | undefined> {
  let content = '', offset = 0, version: string | undefined
  for (;;) {
    const read = await (await ctx.call('files_read_text', {path, offset, limit: headerOnly ? 25 : 1000})).wait()
    if (read.status !== 'completed') {
      if (!offset) return undefined
      throw new Error(`Unable to read ${path}: ${String(read.value)}`)
    }
    const page = read.value
    if (offset && page.version !== version) throw new Error(`Skill changed while reading ${path}`)
    version = page.version
    content += page.content
    if (page.next == null || headerOnly && (!content.startsWith('---') || FRONTMATTER.test(content))) return content
    offset = page.next
  }
}

// Directory evidence belongs to one invocation. Parallel roots and suggestions
// share each page without retaining a workspace view across calls or grants.
function catalog(ctx: any, roots?: readonly string[]) {
  type Entry = {name: string; type: string}
  const cache = new Map<string, Promise<Entry[]>>()
  const paths = [...new Set((roots?.length ? roots : DEFAULT_ROOTS).map(cleanRelPath).filter((p): p is string => !!p))]
  async function pages(path: string) {
    const entries: Entry[] = []
    let offset = 0
    for (;;) {
      const res = await (await ctx.call('files_list', {path, offset, limit: 200})).wait()
      if (res.status !== 'completed') return []
      entries.push(...res.value.entries)
      if (res.value.next == null) return entries
      offset = res.value.next
    }
  }
  function list(path: string) {
    if (!cache.has(path)) cache.set(path, pages(path))
    return cache.get(path)!
  }
  async function directory(path: string) {
    let parent = '.'
    for (const name of path.split('/')) {
      if (!(await list(parent)).some(e => e.type === 'directory' && e.name === name)) return []
      parent = parent === '.' ? name : parent + '/' + name
    }
    return list(parent)
  }
  async function skill(path: string, headerOnly: boolean) {
    if (!(await list(path)).some(e => e.type === 'file' && e.name === 'SKILL.md')) return
    const file = path + '/SKILL.md'
    const content = await readSkillFile(ctx, file, headerOnly)
    if (!content) return
    const parsed = parseAndValidateSkill(file, content)
    if (parsed.valid) return {description: parsed.description!, content}
  }
  async function workspace(root: string) {
    return Promise.all((await directory(root)).map(async entry => {
      if (entry.type !== 'directory' || !NAME_RE.test(entry.name)) return
      const path = root + '/' + entry.name
      const match = await skill(path, true)
      if (match) return {name: entry.name, description: match.description, source: 'workspace', path}
    }))
  }
  async function all() {
    const groups = await Promise.all([...paths.map(workspace), listBuiltinSkills()])
    const skills = new Map<string, Record<string, unknown>>()
    for (const item of groups.flat()) if (item && !skills.has(item.name)) skills.set(item.name, item)
    return [...skills.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)))
  }
  async function read(name: string, topic: string) {
    for (const root of paths) {
      if (!(await directory(root)).some(e => e.type === 'directory' && e.name === name)) continue
      const dir = root + '/' + name
      const match = await skill(dir, topic !== 'SKILL.md')
      if (!match) continue
      const path = dir + '/' + topic
      const content = topic === 'SKILL.md' ? match.content : await readSkillFile(ctx, path, false)
      if (content === undefined) throw new Error(`Unable to read ${path}`)
      return {name, source: 'workspace', path, content}
    }
    return readBuiltinSkill(name, topic)
  }
  return {all, read}
}

export async function skill_list(input: {roots?: string[]}, ctx: any) {
  return {skills: await catalog(ctx, input?.roots).all()}
}
skill_list.description = 'List skills from workspace (.agents/skills, .claude/skills) and built-in package defaults.'
skill_list.input = {
  type: 'object',
  additionalProperties: false,
  properties: {roots: {type: 'array', items: {type: 'string'}}},
}

/** Read a skill (SKILL.md or companion reference file/shorthand) from workspace or built-in defaults. */
export async function skill_read(input: {name: string; topic?: string; roots?: string[]}, ctx: any) {
  const name = input.name?.trim()
  if (!name) throw new Error('Skill name is required')
  const topic = input.topic?.trim()
  const rel = !topic || topic === 'overview' ? 'SKILL.md' : cleanRelPath(topic)
  if (!rel) {
    throw new Error('Invalid skill topic path: must be a clean relative path inside the skill directory')
  }
  const skills = catalog(ctx, input.roots)
  if (name.length <= 64 && NAME_RE.test(name)) {
    const match = await skills.read(name, rel)
    if (match) return match
  }
  const names = (await skills.all()).map(skill => skill.name)
  throw new Error(`Unknown skill "${name}". Available skills: ${names.join(', ')}`)
}
skill_read.description = 'Read a skill (SKILL.md or companion reference file/shorthand) from workspace or built-in defaults.'
skill_read.input = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: {
    name: {type: 'string', minLength: 1},
    topic: {type: 'string'},
    roots: {type: 'array', items: {type: 'string'}},
  },
}

/** Validate a workspace SKILL.md file against the Agent Skills specification. */
export async function skill_check(input: {path: string}, ctx: any) {
  const clean = cleanRelPath(input.path || '')
  if (!clean || (!clean.endsWith('/SKILL.md') && clean !== 'SKILL.md')) {
    throw new Error('path must point to a workspace SKILL.md file (e.g. ".agents/skills/my-skill/SKILL.md")')
  }
  const header = await readSkillFile(ctx, clean, true)
  if (header === undefined) return {valid: false, path: clean, issues: [`Unable to read ${clean}`]}
  const parsed = parseAndValidateSkill(clean, header)
  return {
    valid: parsed.valid,
    path: clean,
    ...(parsed.name && {name: parsed.name}),
    ...(parsed.description && {description: parsed.description}),
    issues: parsed.issues,
  }
}
skill_check.description = 'Validate a workspace SKILL.md file against the Agent Skills specification.'
skill_check.input = {
  type: 'object',
  additionalProperties: false,
  required: ['path'],
  properties: {path: {type: 'string', minLength: 1}},
}

/** Author a spec-compliant Agent Skill (SKILL.md) inside the workspace (default root ".agents/skills"). */
export async function skill_author(input: {name: string; description: string; body: string; root?: string}, ctx: any) {
  const name = input.name?.trim()
  const description = input.description?.trim()
  const body = input.body ?? ''
  if (!name || name.length > 64 || !NAME_RE.test(name)) {
    throw new Error('Skill name must be 1–64 lowercase alphanumeric/hyphen characters (e.g. "release-checklist")')
  }
  if (!description || description.length > 1024) {
    throw new Error('Skill description must be a non-empty string up to 1024 characters')
  }
  const root = cleanRelPath(input.root || '.agents/skills')
  if (!root) throw new Error('Invalid skill root directory')
  const dir = root + '/' + name
  const file = dir + '/SKILL.md'
  const mk = await (await ctx.call('files_create_directory', {path: dir})).wait()
  if (mk.status !== 'completed') throw new Error(`Unable to create directory ${dir}: ${JSON.stringify(mk.value)}`)
  const content = [
    '---',
    `name: ${name}`,
    `description: ${JSON.stringify(description)}`,
    '---',
    '',
    body.trimEnd(),
    '',
  ].join('\n')
  const written = await (await ctx.call('files_write', {path: file, content})).wait()
  if (written.status !== 'completed') throw new Error(`Unable to write ${file}: ${JSON.stringify(written.value)}`)
  return {path: file, name, description, version: written.value?.version}
}
skill_author.description = 'Author a spec-compliant Agent Skill (SKILL.md) inside the workspace (default root ".agents/skills").'
skill_author.input = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'description', 'body'],
  properties: {
    name: {type: 'string', minLength: 1},
    description: {type: 'string', minLength: 1},
    body: {type: 'string'},
    root: {type: 'string'},
  },
}

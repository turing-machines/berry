import {readPackageArchive} from '../adapters/packages/archive.ts'
import {readPackageSource, verifyPackageBytes} from '../adapters/packages/source.ts'
import {packageBundle, packageContent, readPackageMetadata, type PackageMetadata} from '../machine/package.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {immutable} from '../machine/memory/value.ts'
import {exportBundle, importBundle} from '../machine/memory/bundle.ts'
import {buildContentResources} from '../machine/content-resources.ts'
import {readCompiledSource} from '../native/compile.ts'
import {readComposition} from '../native/build.ts'
import {parseYaml} from '../utils/yaml.ts'
import {isObject} from '../utils/object.ts'
import {compare} from '../utils/string.ts'
import {decodeUtf8} from '../utils/utf8.ts'

export const packageFormats = ['bundle', 'skill', 'agent-plugin'] as const
export type PackageInput = Readonly<{format: typeof packageFormats[number]; package?: PackageMetadata; integrity?: string}>

export async function acquirePackage(source: string, options: PackageInput, signal: AbortSignal): Promise<Uint8Array> {
  options = immutable(options)
  return decodePackage(await readPackageSource(source, signal), options, signal)
}

type Skill = Readonly<{name: string; description: string; path: string}>
const pluginSchema = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function readSkill(path: string, bytes: Uint8Array): Skill {
  const source = decodeUtf8(bytes), frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source)
  if (!frontmatter) throw new Error(`${path}: expected SKILL.md YAML frontmatter`)
  const data = parseYaml(frontmatter[1]!, `${path}: invalid Agent Skills YAML`)
  if (!isObject(data) || Object.keys(data).some(key => !['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'].includes(key))
    || typeof data.name !== 'string' || data.name.length > 64 || !skillName.test(data.name)
    || typeof data.description !== 'string' || !data.description.trim() || data.description.length > 1024
    || ['license', 'allowed-tools'].some(key => data[key] !== undefined && typeof data[key] !== 'string')
    || data.compatibility !== undefined && (typeof data.compatibility !== 'string' || data.compatibility.length > 500)
    || data.metadata !== undefined && (!isObject(data.metadata) || Object.values(data.metadata).some(value => typeof value !== 'string'))) {
    throw new Error(`${path}: invalid Agent Skills metadata`)
  }
  const parent = path.split('/').at(-2)
  if (parent !== undefined && parent !== data.name) throw new Error(`${path}: skill name must match its directory`)
  return {name: data.name, description: data.description, path}
}

function readPlugin(files: ReadonlyMap<string, Uint8Array>): {metadata: Omit<PackageMetadata, 'version'> & {version?: string}; skills: Skill[]} {
  const bytes = files.get('plugin.json')
  if (!bytes) throw new Error('Agent Plugins archive requires plugin.json at its root')
  const data: unknown = JSON.parse(decodeUtf8(bytes))
  if (!isObject(data) || data.$schema !== pluginSchema || typeof data.name !== 'string' || data.name.length > 64
    || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(data.name) || /--|\.\./.test(data.name)
    || Object.keys(data).some(key => !['$schema', 'name', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords', 'extensions'].includes(key))
    || ['version', 'description', 'homepage', 'repository', 'license'].some(key => data[key] !== undefined && typeof data[key] !== 'string')
    || data.keywords !== undefined && (!Array.isArray(data.keywords) || data.keywords.some(value => typeof value !== 'string'))
    || data.author !== undefined && (!isObject(data.author) || typeof data.author.name !== 'string'
      || Object.entries(data.author).some(([key, value]) => !['name', 'email', 'url'].includes(key) || typeof value !== 'string'))
    || data.extensions !== undefined && !isObject(data.extensions)) throw new Error('Invalid Agent Plugins 1.0.0 manifest')
  // Refuse a partial import that would falsely claim executable components work.
  // MCP server preparation belongs to its future runtime adapter, not this reader.
  if (files.has('mcp.json') || data.extensions && Object.keys(data.extensions).length) {
    throw new Error('This Agent Plugins import profile supports skills only; MCP servers and client extensions require their runtime adapters')
  }
  const skills = [...files].filter(([path]) => /^skills\/[^/]+\/SKILL\.md$/.test(path)).map(([path, bytes]) => readSkill(path, bytes))
  if (!skills.length) throw new Error('Agent Plugins package has no skills in the supported profile')
  return {metadata: {name: data.name, ...(data.version === undefined ? {} : {version: data.version as string}),
    ...(data.description === undefined ? {} : {description: data.description as string})}, skills}
}

// External instructions stay opaque resources. The native export only describes
// their exact location and connects the existing reader. Foreign {{...}}, [[...]],
// shell syntax and frontmatter never enter Berry's compiler or environment engine.
function skillLibrary(files: ReadonlyMap<string, Uint8Array>, skills: readonly Skill[]): Uint8Array {
  const memory = new Memory()
  const uri = (path: string) => `file:///${path.split('/').map(encodeURIComponent).join('/')}`
  const resources = buildContentResources(memory, [...files].map(([path, bytes]) => ({uri: uri(path),
    mimeType: /\.(md|txt|py|js|mjs|sh|yaml|yml|json|toml)$/i.test(path) ? 'text/plain; charset=utf-8' : 'application/octet-stream',
    blob: Buffer.from(bytes).toString('base64')})))
  const exports = [...skills].sort((a, b) => compare(a.name, b.name)).map(skill => reference(memory.put(readCompiledSource({
    source: {definition: {name: skill.name, description: skill.description}, tools: ['read_resource'],
      instructions: `Read the Agent Skills instructions at ${uri(skill.path)} with read_resource using encoding utf8. Relative references resolve against that resource directory. Packaged files are immutable content, not host paths. Read supporting files with the same reader. Scripts are retained source; running them or installing their dependencies requires separately granted host tools. Metadata such as allowed-tools does not grant authority.`}, references: [],
  }))))
  const root = memory.put({implementation: 'composition-v1', entry: null, routines: [], exports, requirements: [], resources})
  readComposition(ref => memory.get(ref), root)
  return exportBundle(memory, root)
}

// All source formats finish as the same validated finite bundle. Preparation and
// installation are deliberately separate and owned by the existing machine API.
export async function decodePackage(input: Uint8Array, options: PackageInput, signal: AbortSignal): Promise<Uint8Array> {
  signal.throwIfAborted()
  options = immutable(options)
  const bytes = new Uint8Array(input)
  verifyPackageBytes(bytes, options.integrity)
  if (options.package !== undefined) readPackageMetadata(options.package)
  if (options.format === 'bundle') {
    const imported = importBundle(bytes)
    packageContent(ref => imported.memory.get(ref), imported.root)
    return options.package ? packageBundle(bytes, options.package) : bytes
  }
  if (options.format !== 'skill' && options.format !== 'agent-plugin') throw new Error('Unsupported package input format')
  const files = await readPackageArchive(bytes, signal)
  let skills: readonly Skill[], metadata: Partial<PackageMetadata>
  if (options.format === 'skill') {
    const candidates = [...files].filter(([path]) => /^(?:[^/]+\/)?SKILL\.md$/.test(path))
    if (candidates.length !== 1) throw new Error('A .skill archive must contain exactly one root skill')
    const [path, body] = candidates[0]!, skill = readSkill(path, body)
    const parent = path.slice(0, -'SKILL.md'.length)
    if (parent && [...files.keys()].some(path => !path.startsWith(parent))) throw new Error('Skill archive contains files outside its skill directory')
    skills = [skill]
    metadata = {name: skill.name, description: skill.description}
  } else ({skills, metadata} = readPlugin(files))
  const release = readPackageMetadata({...metadata, ...options.package})
  signal.throwIfAborted()
  return packageBundle(skillLibrary(files, skills), release)
}

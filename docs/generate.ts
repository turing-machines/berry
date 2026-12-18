import {execFileSync} from 'node:child_process'
import {copyFile, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {dirname, join, posix} from 'node:path'
import {fileURLToPath} from 'node:url'
import {httpReference} from './http-reference.ts'
import {sdkReference} from './sdk-reference.ts'
import {toolsReference} from './tools-reference.ts'
import {downloads} from './download.ts'
import {externalToolContracts, externalToolsReference} from './external-tools-reference.ts'
import {commands, options} from '../cli/help.ts'
import {help} from '../cli/arguments.ts'
import {frontmatter} from '../utils/markdown.ts'
import {manifestFilename, splitTarget} from '../host/package-manifest.ts'
import {parseMarkdownRoutine} from '../adapters/runners/md-v1.ts'
import {publicEnvironment, type PublicationOrigins} from '../deploy/public/environment.ts'
import {styleSheet} from '../berry-ui/shared/ui/styles.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
export const publicAssets = {
  'berry-ui/shared/assets/icon.png': 'berry.png',
  'berry-ui/shared/assets/fonts': 'fonts',
}
export const documentationTheme = 'berry-ui/shared/ui/documentation.css'
export const runtimeSkillFile = 'skills/runtime/SKILL.md'
const fence = (language: string, content: string, filename?: string) =>
  `\n\n\`\`\`\`${language}${filename ? ' title=' + JSON.stringify(filename) : ''}\n${content.trim()}\n\`\`\`\`\n`

function codeExample(source: string, path: string) {
  return fence('js', source, path)
}

function installCommands(repository: string) {
  return [
    '**macOS (Apple Silicon) and Linux / WSL (x64)**',
    '```sh\ncurl -fsSL ' + repository + '/install.sh | sh\n```',
    '**Windows (x64) · PowerShell**',
    '```powershell\nirm ' + repository + '/install.ps1 | iex\n```',
  ].join('\n\n')
}

async function quickstartGuide(origins: PublicationOrigins) {
  const {yaml, body} = frontmatter(await readFile(join(root, 'docs/quickstart.md'), 'utf8'))!
  const installation = [
    '## Install Berry',
    installCommands(origins.repositoryOrigin),
    'Open a new terminal in your project and start Berry Shell.',
    '```sh\nberry\n```',
  ].join('\n\n')
  return {yaml, body: body.trimStart().replace('<!-- installation -->', installation)
    .replaceAll('../.agents/' + runtimeSkillFile, origins.documentationOrigin + '/' + runtimeSkillFile)}
}

export async function syncReadmeQuickstart(write = false) {
  const file = join(root, 'README.md')
  const readme = await readFile(file, 'utf8')
  const guide = await quickstartGuide(publicEnvironment({}))
  const source = /^## Run from source\n[\s\S]*?(?=^## )/m.exec(guide.body)
  const installSlot = /^## Install Berry\n[\s\S]*?(?=^## Berry Shell$)/m
  const sourceSlot = /^## Run from source\n[\s\S]*?(?=^## Develop$)/m
  if (!source?.index || !installSlot.test(readme) || !sourceSlot.test(readme))
    throw new Error('Missing setup section in Quickstart or README')
  const setup = guide.body.slice(0, source.index)
  const install = setup.replace(/^## /, '### ').replace(/^## Install Berry$/m, '### Or install manually')
  const updated = readme.replace(installSlot, () => '## Install Berry\n\n' + install)
    .replace(sourceSlot, () => source[0])
  if (updated === readme) return
  if (!write) throw new Error('README setup instructions are stale. Run node docs/generate.ts to refresh them.')
  await writeFile(file, updated)
}

if (import.meta.main) await syncReadmeQuickstart(true)

/** Only these public contract owners contribute generated pages. Internal
 * research is never a build input. Replacing the directory removes old pages. */
export async function generateDocumentation(directory: string, origins: PublicationOrigins, files: readonly string[]) {
  const assets = files.filter(path => path.startsWith('docs/public/')).map(path => path.slice('docs/public/'.length))
  assets.push(runtimeSkillFile, externalToolContracts, downloads)
  const skill = join(directory, 'public', runtimeSkillFile)
  await mkdir(dirname(skill), {recursive: true})
  const skillSource = await readFile(join(root, '.agents', runtimeSkillFile), 'utf8')
  await writeFile(skill, skillSource.replaceAll('](/', '](' + origins.documentationOrigin + '/')
    .replace('<!-- installation -->', installCommands(origins.repositoryOrigin)))
  for (const [source, destination] of Object.entries(publicAssets)) {
    const target = join(directory, 'public', destination)
    await rm(target, {recursive: true, force: true})
    for (const path of files) {
      if (path !== source && !path.startsWith(source + '/')) continue
      const asset = posix.join(destination, path.slice(source.length))
      const output = join(directory, 'public', asset)
      await mkdir(dirname(output), {recursive: true})
      await copyFile(join(root, path), output)
      assets.push(asset)
    }
  }
  const generated = join(directory, 'content/reference')
  await rm(generated, {recursive: true, force: true})
  await mkdir(generated, {recursive: true})
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim()
  await rm(join(directory, 'public', downloads), {recursive: true, force: true})
  const quickstart = await quickstartGuide(origins)
  await rm(join(directory, 'content/quickstart.md'), {force: true})
  await writeFile(join(directory, 'content/quickstart.mdx'),
    `---\n${quickstart.yaml}\n---\n\n${quickstart.body}`)
  await copyFile(join(root, 'docs/sandboxes.md'), join(directory, 'content/sandboxes.md'))
  // Use the same Minimalism tokens as the Console for both color schemes.
  await writeFile(join(directory, 'minimalism.css'), styleSheet('minimalism') + '\n' + await readFile(join(root, documentationTheme), 'utf8'))
  const dirty = Boolean(execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], {cwd: root, encoding: 'utf8'}).trim())
  const publicRevision = process.env.BERRY_DOCS_PUBLIC_REVISION
  if (publicRevision && !/^[a-f0-9]{40}$/.test(publicRevision)) throw new Error('Invalid public source revision')
  const repository = 'https://github.com/turing-machines/berry'
  const sourceUrl = publicRevision ? repository + '/tree/' + publicRevision : repository
  await writeFile(join(directory, 'publication.json'), JSON.stringify({runtime: revision, sourceUrl, dirty, ...origins}, null, 2) + '\n')
  const page = async (slug: string, title: string, description: string, body: string, folder = generated, extension = '.md') => {
    await writeFile(join(folder, slug + extension), `---\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}\n`)
  }
  await page('tools', 'Runtime Tools', 'Native operations for sessions, threads, calls, ports, timers, state, content, history, context and tool discovery.', toolsReference(), join(directory, 'content'))
  await page('external-tools', 'External Tools', 'Tools supplied by the host and its adapters, with arguments, limits and usage examples.',
    await externalToolsReference(join(directory, 'public')), join(directory, 'content'))
  await page('http', 'Runtime HTTP API', 'HTTP operations for working with sessions, their published resources and model defaults.', httpReference())
  await page('sdk', 'SDK packages and client methods', 'Install the SDK and inspect its Berry client.', await sdkReference(root, directory), generated, '.mdx')
  await page('cli', 'CLI commands', 'Help from the same CLI shipped with this source.',
    ['', ...Object.keys(commands)].map(command => '\n## ' + (command ? '`berry ' + command + '`' : 'Command overview')
      + fence('text', help(commands, options, command))).join(''))
  const patterns = join(root, 'packages/authoring/patterns')
  const patternLinks = (body: string) => body.replace(/`patterns\.([a-z_]+)`/g, (_, id: string) =>
    '[`patterns.' + id + '`](/reference/' + (id === 'composition_patterns' ? 'patterns' : 'patterns/' + id) + ')')
  const patternNames: Record<string, string> = {
    react: 'ReAct', ircot: 'IRCoT', lats: 'LATS', pal: 'PAL', memgpt: 'MemGPT', rewoo: 'ReWOO',
    alphaevolve: 'AlphaEvolve', llm_compiler: 'LLM Compiler', self_rag: 'Self-RAG', code_act: 'CodeAct',
    retrieval_augmented_generation: 'Retrieval-augmented generation (RAG)',
  }
  await mkdir(join(generated, 'patterns'), {recursive: true})
  for (const file of (await readdir(patterns)).sort()) {
    if (!file.endsWith('.md')) continue
    const id = file.slice(0, -3)
    const source = frontmatter(await readFile(join(patterns, file), 'utf8'))!
    const description = /^description: (.+)$/m.exec(source.yaml)![1]!
    if (id === 'composition_patterns') {
      await page('patterns/index', 'Agent design patterns', description, patternLinks(source.body))
      continue
    }
    const body = source.body.replace(/^```markdown\n(---\n[\s\S]*?)\n```$/gm, (block, routine: string) => {
      const parsed = parseMarkdownRoutine(routine, id)
      const allTools = [...parsed.tools, ...parsed.deferredTools]
      return '**Required for `' + parsed.name + '`**' +
        (allTools.length ? ' — tools ' + allTools.map(name => '`' + name + '`').join(', ') : '') + '.\n\n' + block
    })
    const name = patternNames[id] ?? id.charAt(0).toUpperCase() + id.slice(1).replaceAll('_', ' ')
    await page('patterns/' + id, name + ' agent pattern', description,
      '[Agent design patterns](/reference/patterns) · `patterns.' + id + '`\n\n' + patternLinks(body))
  }
  const echoDirectory = join(root, 'examples/echo')
  const echoManifest = await readFile(join(echoDirectory, manifestFilename), 'utf8')
  const echo = JSON.parse(echoManifest) as {main: string}
  const echoEntry = echo.main
  const echoFile = splitTarget(echoEntry).file
  await page('echo', 'Echo starter', 'A code-only example for checking a runtime without model calls.',
    'Save these two files in an empty directory. If you have a Berry checkout, the same project is in `examples/echo`.\n'
    + fence('json', echoManifest, manifestFilename)
    + codeExample(await readFile(join(echoDirectory, echoFile), 'utf8'), echoFile)
    + '\nFrom the project directory, run\n'
    + fence('sh', "berry run . --input '" + (await readFile(join(echoDirectory, 'input.json'), 'utf8')).trim() + "' --json")
    + '\nThe CLI prints a JSON event per line. Look for an `outcome` event with `value.status` equal to `completed` and `value.value` equal to `{"message":"Hello, Ada!"}`. To call Echo from your application, follow the [SDK example](/sdk).\n'
    + '\n## Evaluate the greeting\n[Write a scenario, grade the greeting and compare two runs](/evaluations#create-your-first-scenario).')
  const example = (await Promise.all(['suite.json', manifestFilename, 'MAIN.mjs', 'grade.mjs'].map(async file => {
    const path = 'evals/' + file
    const source = await readFile(join(echoDirectory, path), 'utf8')
    return file.endsWith('.mjs') ? codeExample(source, path) : fence('json', source, path)
  }))).join('\n')
  const evaluations = await readFile(join(root, 'docs/evaluations.md'), 'utf8')
  await page('evaluations', 'Evaluations', 'Write a scenario, run your agent, and measure correctness, latency and cost.',
    evaluations.replace('<!-- echo evaluation files -->', () => example), join(directory, 'content'))
  await writeFile(join(generated, 'meta.json'), JSON.stringify({title: 'Reference', pages: ['http', 'sdk', 'cli', 'patterns', 'echo']}) + '\n')
  return assets
}

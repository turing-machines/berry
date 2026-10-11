import {readFile, writeFile, mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {hostedDeclaration} from '../composition/hosted-assembly.ts'
import {buildAssembly} from '../composition/assembly.ts'

const [profiles, output, format, ...extra] = process.argv.slice(2)
if (!profiles || !output || extra.length || format !== undefined && format !== '--declaration') throw new Error('Usage: node scripts/hosted-assembly.ts <public-profiles.json> <new-output> [--declaration]')
const bytes = await readFile(profiles)
if (bytes.length > 524288) throw new Error('Hosted model profiles exceed 512 KiB')
const declaration = hostedDeclaration(await readFile(new URL('../assemblies/assistant/machine.yaml', import.meta.url), 'utf8'), JSON.parse(bytes.toString('utf8')))
if (format === '--declaration') {
  await writeFile(output, declaration + '\n', {flag: 'wx'})
  process.exit(0)
}
const root = await mkdtemp(join(tmpdir(), 'berry-hosted-assembly-'))
try {
  const path = join(root, 'machine.yaml')
  await writeFile(path, declaration)
  await writeFile(output, await buildAssembly(path), {flag: 'wx'})
} finally {await rm(root, {recursive: true, force: true})}

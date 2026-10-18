import {writeFile} from 'node:fs/promises'
import {buildHostedAssembly, readHostedDeclaration} from '../composition/hosted-assembly.ts'

const [output, format, ...extra] = process.argv.slice(2)
if (!output || extra.length || format !== undefined && format !== '--declaration') throw new Error('Usage: node scripts/hosted-assembly.ts <new-output> [--declaration]')
await writeFile(output, format === '--declaration' ? await readHostedDeclaration() + '\n' : await buildHostedAssembly(), {flag: 'wx'})

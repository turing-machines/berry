import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const manifestName = '.berry-desktop-files.json'

function paths(value: unknown): string[] {
  if (!Array.isArray(value) || new Set(value).size !== value.length || value.some(file => typeof file !== 'string'
    || file === manifestName || file.includes('\\') || file.includes(':') || file.includes('\0')
    || file.split('/').some(part => !part || part === '.' || part === '..'))) throw new Error('Invalid desktop deployment manifest')
  return value as string[]
}

function safePath(root: string, relative: string, checked?: Set<string>): string {
  let current = root
  for (const part of relative.split('/')) {
    current = join(current, part)
    if (checked?.has(current)) continue
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error('Desktop deployment cannot traverse symbolic links')
    checked?.add(current)
  }
  return current
}

// Distribution ownership comes from the manifest. User files outside that list
// are preserved, including native machine state and separately delivered APKs.
export function deployDesktop(source: string, destination: string, replace = false): number {
  source = resolve(source); destination = resolve(destination)
  if (source === destination || source.startsWith(destination + '/') || destination.startsWith(source + '/')) throw new Error('Desktop paths must be separate')
  if (!existsSync(join(source, 'Berry.exe')) || !existsSync(join(source, 'resources/app.asar'))) throw new Error('Desktop distribution is incomplete')
  if (existsSync(destination) && lstatSync(destination).isSymbolicLink()) throw new Error('Desktop destination cannot be a symbolic link')
  const manifest = safePath(destination, manifestName)
  const previous = !replace && existsSync(manifest) ? paths(JSON.parse(readFileSync(manifest, 'utf8'))) : []
  const files: string[] = []
  const visit = (directory: string) => {
    for (const entry of readdirSync(join(source, directory), { withFileTypes: true })) {
      const file = directory ? `${directory}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) throw new Error(`Desktop source cannot contain symbolic links: ${file}`)
      if (entry.isDirectory()) visit(file)
      else if (entry.isFile()) files.push(file)
      else throw new Error('Unexpected desktop distribution entry')
    }
  }
  visit(''); paths(files)
  const checked = new Set<string>()
  for (const file of [...files, ...previous]) safePath(destination, file, checked)
  if (replace) rmSync(destination, { recursive: true, force: true })
  for (const file of files) {
    const target = safePath(destination, file)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(join(source, file), target)
  }
  const current = new Set(files)
  for (const file of previous) if (!current.has(file)) {
    const path = safePath(destination, file)
    if (existsSync(path)) unlinkSync(path)
  }
  const temporary = safePath(destination, manifestName + '.tmp')
  writeFileSync(temporary, JSON.stringify(files))
  renameSync(temporary, manifest)
  return files.length
}

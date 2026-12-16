import {readFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'

export type Build = Readonly<{build: number; revision: string}>

export async function installedBuild(directory = dirname(process.execPath)): Promise<Build | undefined> {
  let text: string
  try {text = await readFile(join(directory, 'build.json'), 'utf8')}
  catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error}
  const value = JSON.parse(text) as Build
  if (!Number.isSafeInteger(value.build) || value.build < 1 || !/^[a-f0-9]{40}$/.test(value.revision))
    throw new Error('Invalid installed Berry build')
  return {build: value.build, revision: value.revision}
}

export async function buildArtifactId(packageRoot: string): Promise<string> {
  const build = await installedBuild(resolve(packageRoot, '../../..'))
  return build ? `build-${build.build}-${build.revision.slice(0, 12)}` : 'source'
}

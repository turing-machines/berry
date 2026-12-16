import {accessSync, constants, statSync} from 'node:fs'
import {delimiter, isAbsolute, join} from 'node:path'

// Resolve placement-owned programs once; relative search paths would implicitly
// let the selected workspace substitute an executable.
export function executable(name: string): string | undefined {
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(path => isAbsolute(path))) {
    const path = join(directory, process.platform === 'win32' ? name + '.exe' : name)
    try {
      accessSync(path, constants.X_OK)
      if (statSync(path).isFile()) return path
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes((error as NodeJS.ErrnoException).code!)) throw error
    }
  }
}

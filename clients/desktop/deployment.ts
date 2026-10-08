import {lstatSync} from 'node:fs'
import {join} from 'node:path'

export const desktopManifest = '.berry-desktop-files.json'
export const desktopPending = '.berry-desktop-pending.json'
export const desktopTransfer = '.berry-desktop-transfer.tmp'

export function requireCompleteDeployment(directory: string): void {
  try {lstatSync(join(directory, desktopPending))}
  catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error}
  throw new Error('Berry installation was interrupted. Complete the same verified desktop deployment before opening this installation. Your machine data has not been reset.')
}

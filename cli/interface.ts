import {spawn} from 'node:child_process'
import {release} from 'node:os'

export async function openBrowser(url: string, signal: AbortSignal): Promise<void> {
  const windows = process.platform === 'win32' || process.platform === 'linux' && /microsoft/i.test(release())
  const command = windows ? 'rundll32.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
  const args = windows ? ['url.dll,FileProtocolHandler', url] : [url]
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {stdio: 'ignore', windowsHide: true, signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])})
    child.once('error', reject)
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('The browser opener did not complete')))
  })
}

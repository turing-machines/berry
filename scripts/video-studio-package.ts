import {writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {buildFile} from '../composition/build.ts'

// Example preparation choices; the existing connections contract retains the exact
// mapping. Agents can select other installations without rewriting their source.
export const videoStudioConnections = Object.freeze({
  'image.sunburst': 'openrouter-gpt-image-2.5-sunburst', 'image.flare': 'openrouter-gpt-image-2.5-flare',
  'video.clip': 'gemini-media.clip', 'video.music': 'gemini-media.music',
  'video.collect': 'gemini-media.collect', 'video.probe': 'ffmpeg.probe', 'video.render': 'ffmpeg.render',
  'video.sample': 'ffmpeg.sample',
})

export async function videoReviewPackage(): Promise<Uint8Array> {
  return buildFile(fileURLToPath(new URL('../bundles/video-studio/tooling/package.yaml', import.meta.url)))
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/video-studio-package.ts <new-output.bundle>')
  const bytes = await videoReviewPackage()
  await writeFile(process.argv[2]!, bytes, {flag: 'wx'})
  console.log(JSON.stringify({path: process.argv[2], bytes: bytes.length}))
}

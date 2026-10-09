import {readFile, writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {buildDirectory} from '../adapters/workspace/directory.ts'
import {importBundle, exportBundle} from '../machine/memory/bundle.ts'
import {reference} from '../machine/memory/memory.ts'
import {packageBundle} from '../machine/package.ts'

// Example preparation choices; the existing connections contract retains the exact
// mapping. Agents can select other installations without rewriting their source.
export const videoStudioConnections = Object.freeze({
  'image.sunburst': 'openrouter-gpt-image-2.5-sunburst', 'image.flare': 'openrouter-gpt-image-2.5-flare',
  'video.clip': 'gemini-media.clip', 'video.music': 'gemini-media.music',
  'video.collect': 'gemini-media.collect', 'video.probe': 'ffmpeg.probe', 'video.render': 'ffmpeg.render',
  'video.sample': 'ffmpeg.sample',
})

export async function videoReviewPackage(): Promise<Uint8Array> {
  const children = await Promise.all(['entry.mjs', 'review.mjs'].map(async name => ({name,
    value: {type: 'file' as const, executable: false, blob: (await readFile(new URL('../bundles/video-studio/tooling/' + name, import.meta.url))).toString('base64')}})))
  const {memory, root} = importBundle(buildDirectory({type: 'directory', children}))
  const definition = memory.put({implementation: 'host-module-v1', program: reference(root), entry: 'entry.mjs', dependencies: [],
    capabilities: ['{id}.open'],
    presentation: {name: 'Video Studio review', description: 'Read-only playback of retained projects through existing Services and Content.', publisher: 'Example', version: '1', family: 'tools'}})
  return packageBundle(exportBundle(memory, definition), {name: 'example/video-review', version: '1'})
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/video-studio-package.ts <new-output.bundle>')
  const bytes = await videoReviewPackage()
  await writeFile(process.argv[2]!, bytes, {flag: 'wx'})
  console.log(JSON.stringify({path: process.argv[2], bytes: bytes.length}))
}

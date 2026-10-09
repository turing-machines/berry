import {join} from 'node:path'
import {readFile} from 'node:fs/promises'
import {videoStudioProcessing} from '../../tests/fixtures/video-studio-processing.ts'
import type {DesktopSession} from '../windows/session.ts'
import assert from 'node:assert/strict'

export default async function run(session: DesktopSession, input: {ffmpeg: string; ffprobe: string; runtimeHost: string}) {
  const files = ['components/computer/process.ts', 'components/computer/resource.ts', 'components/ffmpeg/component.ts', 'components/ffmpeg/render.mjs',
    ...['main', 'plan', 'design', 'inspect_edit'].map(name => 'bundles/video-studio/' + name + '.md')]
  for (const file of files) assert.deepEqual(await readFile(join(input.runtimeHost, file)), await readFile(new URL('../../' + file, import.meta.url)),
    'The exercised implementation must equal the packaged candidate: ' + file)
  const directory = join(session.workspace, 'processing-witness')
  const result = await videoStudioProcessing(directory, input.ffmpeg, input.ffprobe)
  await session.evidence.json('result', result)
  await session.evidence.save('processing-history.bundle', await readFile(join(directory, 'history.bundle')), 'application/octet-stream')
  await session.evidence.save('film.mp4', await readFile(join(directory, 'film.mp4')), 'video/mp4')
}

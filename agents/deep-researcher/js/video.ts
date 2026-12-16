import {hash} from 'node:crypto'
import {inspectMedia} from './sources.ts'
import {object, operand, valueOf} from './tools.ts'

const coordinate = {type: 'number', minimum: 0, maximum: 1}
const fit = "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease"

function temporaryFile(callId, parts, extension) {
  return {path: 'research-' + hash('sha256', JSON.stringify([callId, ...parts])) + extension}
}

async function renderFrame(clip, seek, filter, description, ctx) {
  // Concurrent tool calls share the immutable input and own separate outputs.
  const output = temporaryFile(ctx.id, [clip.path, seek, filter], '.jpg')
  const process = await valueOf(ctx.call('computer_exec', {command: 'ffmpeg', timeout: 30000,
    args: ['-nostdin', '-v', 'error', '-n', '-protocol_whitelist', 'file', '-format_whitelist', clip.formats,
      ...seek, '-i', clip.path, '-map', '0:V:0', '-vf', filter, '-frames:v', '1', '-atomic_writing', '1', output.path]}))
  if (process.exitCode !== 0) throw new Error(process.stderr || 'FFmpeg did not produce a frame.')
  const {parts: [source, image]} = await valueOf(ctx.call('files_read_media', {...output, mediaType: 'image/jpeg'},
    {permissions: ['files_read_media', 'content_retain']}))
  await valueOf(ctx.call('files_delete', {...output, version: source.data.version}))
  return {...image, metadata: {description}}
}

video_frame.description = 'See the original video at seconds. Omit region for the complete frame or specify its normalized left, top, width and height.'
video_frame.input = object({video: operand, seconds: {type: 'number'},
  region: object({x: coordinate, y: coordinate, width: coordinate, height: coordinate})}, ['video', 'seconds'])
export async function video_frame({video, seconds, region}, ctx) {
  const clip = await valueOf(ctx.call('content_read', {operand: video}))
  if (!Number.isFinite(seconds) || seconds < 0 || seconds >= clip.duration) throw new Error('Timestamp outside the video.')
  let filter = fit
  if (region) {
    const {x, y, width, height} = region
    if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 1 || y + height > 1) throw new Error('Region outside the frame.')
    filter = 'crop=iw*' + width + ':ih*' + height + ':iw*' + x + ':ih*' + y + ',scale=960:960:force_original_aspect_ratio=decrease'
  }
  const description = 'Frame at ' + seconds + ' s' + (region ? ', region ' + JSON.stringify(region) : ', complete frame')
  await ctx.io.write({progress: description})
  return {parts: [await renderFrame(clip, ['-ss', String(seconds)], filter, description, ctx)]}
}

export async function inspectVideo(file, question, origin, ctx, probe, duration) {
  const input = temporaryFile(ctx.id, [file.$ref], '.video')
  const {version} = await valueOf(ctx.call('files_export', {...input, file}))
  const clip = {path: input.path, formats: probe.format.format_name, duration}
  try {
    const step = duration / 6
    const overview = await renderFrame(clip, [], 'fps=1/' + step + ':start_time=0:round=up,scale=384:256:force_original_aspect_ratio=decrease,pad=384:256:(ow-iw)/2:(oh-ih)/2,tile=3x2',
      'Video frames in row-major order, sampled every ' + step + ' seconds from 0 s.', ctx)
    await ctx.io.write({progress: 'Prepared sampled video frames from ' + origin.filename})
    const context = [{data: probe}], middle = duration / 2
    let issue
    try {
      context.push(await renderFrame(clip, ['-ss', String(middle)], fit, 'Representative frame at ' + middle + ' s.', ctx))
    } catch (error) {issue = 'Representative frame: ' + error.message}
    const visual = await inspectMedia(overview, question, origin, ctx, context, async detail => {
      // Only the owning invocation can mint the descriptor. A model supplies neither a path nor decoder options.
      const video = await valueOf(ctx.call('content_retain', {value: clip}))
      return valueOf(ctx.call('inspect_video', {parts: [{text: question}, {text: detail}, {data: {video, duration}}, ...context, overview]},
        {calls: Math.max(1, Math.floor(ctx.remainingCalls / 2))}))
    })
    if (issue) visual.issues.push(issue)
    return visual
  } finally {
    await valueOf(ctx.call('files_delete', {...input, version}))
  }
}

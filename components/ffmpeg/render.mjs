import {writeFile} from 'node:fs/promises'

const stamp = seconds => {
  const cs = Math.round(seconds * 100)
  return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`
}
const label = text => {
  if (typeof text !== 'string' || text.length > 100 || /[{}\\\r\n]/.test(text)) throw new Error('Caption requires at most 100 plain characters without ASS control syntax')
  return text
}
export function captions(shots, title) {
  let time = 0
  const events = shots.map(shot => {
    const start = time; time += shot.seconds
    return `Dialogue: 0,${stamp(start)},${stamp(time)},Caption,,0,0,0,,${label(shot.caption)}`
  })
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: 1280\nPlayResY: 720\nWrapStyle: 2\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Caption,DejaVu Sans,32,&H00FFFFFF,&H00FFFFFF,&H00202020,&H80000000,0,0,0,0,100,100,0,0,1,2,0,2,70,70,55,1\nStyle: Title,DejaVu Sans,25,&H00FFFFFF,&H00FFFFFF,&H00202020,&H80000000,-1,0,0,0,100,100,3,0,1,1,0,7,55,55,42,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,${stamp(Math.min(4, time))},Title,,0,0,0,,${label(title)}\n${events.join('\n')}\n`
}

// Finite visual evidence, not motion/audio analysis. Preserve the source and
// sampling positions so a consumer can state exactly what it inspected.
export async function sample({input, call, workspace, readAsset, saveFile, run}) {
  const count = input.count ?? 12
  if (!Number.isSafeInteger(count) || count < 1 || count > 12) throw new Error('Sampling requires between 1 and 12 frames')
  const directory = 'samples/' + call.id.replace(/[^a-zA-Z0-9_-]/g, '_')
  await workspace.createDirectory(directory, call.signal)
  const asset = await readAsset(input.file, directory + '/source.media', call)
  if (!/^(video|image)\//.test(asset.mediaType)) throw new Error('Visual sampling requires a video or image file')
  const probe = JSON.parse(await run('probe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', 'source.media'], directory, call))
  const video = probe.streams?.find(stream => stream.codec_type === 'video')
  if (!video) throw new Error('The supplied file has no decodable visual stream')
  const still = asset.mediaType.startsWith('image/'), seconds = still ? 0 : Number(video.duration ?? probe.format?.duration)
  if (!still && (!Number.isFinite(seconds) || seconds <= 0)) throw new Error('Visual sampling requires an observed finite duration')
  const samples = Array.from({length: still ? 1 : count}, (_, index) => ({cell: index + 1, seconds: still ? 0 : (index + 0.5) * seconds / count}))
  await contactSheet({source: 'source.media', samples, directory, call, run})
  const contact = await saveFile(directory + '/contact.jpg', 'image/jpeg', 'contact.jpg', call)
  return {isError: false, content: {source: input.file, mediaType: asset.mediaType, seconds, probe, contact: contact.file, samples}}
}

async function contactSheet({source, samples, directory, call, run}) {
  for (const [index, sample] of samples.entries()) {
    await run('ffmpeg', ['-hide_banner', '-nostdin', '-n', '-ss', String(sample.seconds), '-i', source, '-vf',
      'scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2,setsar=1',
      '-frames:v', '1', '-threads', '2', `sample-${index}.jpg`], directory, call)
  }
  await run('ffmpeg', ['-hide_banner', '-nostdin', '-n', '-i', 'sample-%d.jpg', '-vf', `tile=4x${Math.ceil(samples.length / 4)}:nb_frames=${samples.length}`,
    '-frames:v', '1', '-threads', '2', 'contact.jpg'], directory, call)
}

export async function render({input, call, workspace, readAsset, saveFile, run}) {
  const shots = input.shots
  if (!Array.isArray(shots) || !shots.length) throw new Error('An edit requires at least one shot')
  const total = shots.reduce((sum, shot) => sum + shot.seconds, 0)
  if (!Number.isSafeInteger(total) || total <= 0 || shots.some(shot => !Number.isSafeInteger(shot.seconds) || shot.seconds < 1))
    throw new Error('An edit requires positive integer shot durations and a finite timeline')
  if (input.musicMode !== undefined && !['once', 'loop'].includes(input.musicMode)) throw new Error('Unsupported soundtrack mode')
  shots.forEach(shot => label(shot.caption)); label(input.title)
  const directory = 'video/' + call.id.replace(/[^a-zA-Z0-9_-]/g, '_')
  await workspace.createDirectory(directory, call.signal)
  const physical = await workspace.directory(directory)
  const observations = []
  // Only one source decoder is open at a time, independently of film length.
  for (const [index, shot] of shots.entries()) {
    const path = `${directory}/input-${index}.mp4`
    const asset = await readAsset(shot.file, path, call)
    if (asset.mediaType !== 'video/mp4') throw new Error('The finite editor accepts MP4 shots')
    const observed = JSON.parse(await run('probe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', `input-${index}.mp4`], directory, call))
    const video = observed.streams?.find(stream => stream.codec_type === 'video')
    if (!video || !(Number(video.duration ?? observed.format?.duration) >= shot.seconds - 1 / 24)) throw new Error('A source video is shorter than its selected edit')
    observations.push({file: shot.file, probe: observed})
    await writeFile(`${physical}/captions-${index}.ass`, captions([shot], index === 0 ? input.title : ''), {flag: 'wx'})
    await run('ffmpeg', ['-hide_banner', '-nostdin', '-n', '-i', `input-${index}.mp4`, '-an', '-vf',
      `trim=duration=${shot.seconds},setpts=PTS-STARTPTS,scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,fps=24,setsar=1,format=yuv420p,subtitles=captions-${index}.ass`,
      '-filter_threads', '2', '-c:v', 'libx264', '-threads', '2', '-preset', 'medium', '-crf', '20', '-t', String(shot.seconds), `shot-${index}.mp4`], directory, call)
  }
  await readAsset(input.music, directory + '/music.audio', call)
  const audio = JSON.parse(await run('probe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', 'music.audio'], directory, call))
  const musicSeconds = Number(audio.format?.duration)
  if (!audio.streams?.some(stream => stream.codec_type === 'audio') || !Number.isFinite(musicSeconds) || musicSeconds <= 0 || input.musicMode !== 'loop' && musicSeconds < total)
    throw new Error('The soundtrack must cover the selected duration unless loop mode is explicitly selected')
  await writeFile(physical + '/shots.ffconcat', 'ffconcat version 1.0\n' + shots.map((_, index) => `file shot-${index}.mp4\n`).join(''), {flag: 'wx'})
  const args = ['-hide_banner', '-nostdin', '-n', '-f', 'concat', '-safe', '1', '-i', 'shots.ffconcat',
    ...(input.musicMode === 'loop' ? ['-stream_loop', '-1'] : []), '-i', 'music.audio', '-map', '0:v:0', '-map', '1:a:0',
    '-af', `atrim=duration=${total},asetpts=PTS-STARTPTS,aresample=48000,afade=t=out:st=${Math.max(0, total - 1.5)}:d=${Math.min(1.5, total)}`,
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-threads', '2', '-t', String(total), '-movflags', '+faststart', 'edit.mp4']
  await run('ffmpeg', args, directory, call)
  const probe = JSON.parse(await run('probe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', 'edit.mp4'], directory, call))
  const video = probe.streams?.find(stream => stream.codec_type === 'video'), sound = probe.streams?.find(stream => stream.codec_type === 'audio')
  if (!video || !sound || video.width !== 1280 || video.height !== 720 || Math.abs(Number(probe.format?.duration) - total) > 0.15)
    throw new Error('Rendered output failed independent track, dimensions or duration verification')
  const samples = []
  // Seek to known original timestamps; review never guesses shot identity from cell order.
  const count = Math.min(12, total * 2)
  for (let index = 0; index < count; index++) {
    const timestamp = Math.min(total - 1 / 24, Math.floor((index + 0.5) * total / count * 24) / 24)
    let boundary = 0, shotIndex = 0
    while (shotIndex < shots.length - 1 && boundary + shots[shotIndex].seconds <= timestamp) boundary += shots[shotIndex++].seconds
    samples.push({cell: index + 1, seconds: timestamp, shot: shotIndex})
  }
  await contactSheet({source: 'edit.mp4', samples, directory, call, run})
  const file = await saveFile(directory + '/edit.mp4', 'video/mp4', 'edit.mp4', call)
  const contact = await saveFile(directory + '/contact.jpg', 'image/jpeg', 'contact.jpg', call)
  return {isError: false, content: {file: file.file, contact: contact.file, samples, seconds: total, path: directory + '/edit.mp4', probe,
    sources: observations, soundtrack: {file: input.music, mode: input.musicMode ?? 'once', probe: audio}}}
}

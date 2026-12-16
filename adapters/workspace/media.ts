import type {Workspace} from './workspace.ts'
import {Refusal} from '../refusal.ts'
import {fitImage, imageDimensions, imageMediaType} from '../images/image.ts'
import {fileName} from '../../utils/file-format.ts'

export async function readWorkspaceMedia(workspace: Workspace, path: string, mediaType: string, signal: AbortSignal) {
  const raster = imageMediaType(mediaType)
  const file = await workspace.bytes(path, signal, raster ? 64 * 1024 * 1024 : workspace.maxBytes)
  const source = {path, version: file.version, bytes: file.bytes}, filename = fileName(path)
  try {
    if (file.bytes <= workspace.maxBytes) {
      if (raster) await imageDimensions(file.content, mediaType)
      signal.throwIfAborted()
      return {source, content: file.content, filename, mediaType}
    }
    const fitted = await fitImage(file.content, {bytes: workspace.maxBytes})
    signal.throwIfAborted()
    return {source: {...source, shown: {mediaType: fitted.mediaType, width: fitted.width, height: fitted.height, bytes: fitted.bytes.length}},
      content: fitted.bytes, filename, mediaType: fitted.mediaType}
  } catch {signal.throwIfAborted(); throw new Refusal('The file is not a readable ' + mediaType + ' image')}
}

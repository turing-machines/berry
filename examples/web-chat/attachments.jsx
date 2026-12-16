import {createContext, useContext, useMemo} from 'react'
import {FileCard} from '@berry/ui'
import {attachmentInfo, FileDialog, retainedMedia, VisualFile} from '@berry/ui/web'

export const FileOrigin = createContext(null)

// A retained ref can only be read at the event which delivered it. Drafts
// already have a local object URL and need no runtime authority.
function useOriginal(part) {
  const origin = useContext(FileOrigin)
  return useMemo(() => 'file' in part ? retainedMedia(origin.api, part, origin.source) : part,
    [part, origin])
}

export function AttachmentMedia({part, thumbnail = false, fit = false, contentFit, onAspect}) {
  const original = useOriginal(part)
  const {kind, visual} = attachmentInfo(part)
  return visual || kind === 'audio' ? <VisualFile part={original} kind={kind} thumbnail={thumbnail} fit={fit} contentFit={contentFit} onAspect={onAspect} />
    : <FileCard part={part} />
}

export function OpenAttachment({part, close}) {
  const original = useOriginal(part)
  return <FileDialog part={original} close={close}>{source => <AttachmentMedia part={source} fit />}</FileDialog>
}

import type {AreaCommentProps, SelectionCommentProps} from './contracts.ts'

// Native views expose neither their text selection nor a capture of what they
// show, so they offer no comment on a selection rather than a broken one.
export function SelectionComment({children}: SelectionCommentProps) {
  return <>{children}</>
}

export function AreaComment({children}: AreaCommentProps) {
  return <>{children({active: false})}</>
}

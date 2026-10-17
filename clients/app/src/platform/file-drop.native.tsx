import type {DroppedImage, FileDropProps, PickedFile, WorkspacePath} from './contracts.ts'

// Native conversations attach files through the picker; nothing is dragged here.
export function dragEntry(_value: WorkspacePath): (node: unknown) => undefined {
  return () => undefined
}

export function FileDrop({children}: FileDropProps) {
  return <>{children}</>
}

export async function imageFile(_image: DroppedImage): Promise<PickedFile> {
  throw new Error('Images cannot be dropped here')
}

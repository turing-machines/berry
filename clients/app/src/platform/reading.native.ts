import type {ReadingList} from './reading'

export function useReadingGesture(_list: ReadingList, interrupt: () => void) {
  return {onScrollBeginDrag: interrupt}
}

// Native FlatList cell layout is measured by ConversationFeed itself.
export function readingAnchor(_list: ReadingList) {return undefined}
export function readingLayout(_list: ReadingList, _id: string) {return undefined}
export function readingEnd(_list: ReadingList): number | undefined {return undefined}

/**
 * THE TAIL LAW: the record is drawn in a plain scroll, and the eye either
 * follows the tail or reads history — one flag, read from what the reader
 * does, never from where a programmatic move happens to be mid-flight.
 * At the tail (within the slack) the flag holds true, whoever brought the
 * view there. An UPWARD move is the reader leaving: the pin only ever
 * moves down, and a shrink that clamps the view lands at the tail, so no
 * move of the glass's own reads as leaving. Any other move keeps the
 * standing flag — a pin in flight, or a reader in history scrolling down
 * short of the end. React-free: the pane hosts, the law witnesses here.
 */

/** Rounding air at the tail — fractional offsets under zoom — never a
 * reading position: one wheel notch is several times this. */
export const TAIL_SLACK = 8

export type TailReading = Readonly<{ offset: number; content: number; viewport: number }>

export const atTailOf = (reading: TailReading): boolean => reading.content - reading.viewport - reading.offset <= TAIL_SLACK

export const followsAfter = (standing: boolean, reading: TailReading, lastOffset: number): boolean =>
  atTailOf(reading) ? true : reading.offset < lastOffset ? false : standing

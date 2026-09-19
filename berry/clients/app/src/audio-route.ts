/** Where a call's voice comes out on a device that has the choice: the loudspeaker or the earpiece. */
export type AudioRoute = Readonly<{
  subscribe(listener: () => void): () => void
  /** True while the loudspeaker is the choice. */
  speaker(): boolean
  choose(speaker: boolean): void
}>

/** A computer and a browser play a call where the system says, so there is no choice to show. */
export const audioRoute: AudioRoute | undefined = undefined

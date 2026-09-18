/** Who has the floor: whether words the machine holds for a call, a task's ending, a summary, should be spoken now or
 * wait for a pause in the people's own talk. The seed's floor program answers with the probability that Berry should
 * speak now and an urgency level (0 keeps until the call ends, 3 now, whatever the talk). */
export type FloorAnswer = Readonly<{ speak: number; urgency: number }>
/** What is asked: the held words by their id, what kind of ending they are, the recent exchange on the call's line and
 * how long nobody has spoken, in milliseconds. */
export type FloorAsk = Readonly<{ id: string; words: string; kind: string; transcript: readonly Readonly<{ role: string; text: string }>[]; silenceMs: number }>
/** The port the sessions owner hands a call's delivery to; the composition owns it. */
export type FloorPort = Readonly<{ decide(ask: FloorAsk, signal?: AbortSignal): Promise<FloorAnswer | undefined> }>
/** Words the sessions owner hands to the floor instead of delivering them itself: the ending of `from`, the machine
 * value `value` the chat line already got, for the call `to`. */
export type HeldDelivery = Readonly<{ id: string; to: import("../memory/address.ts").Address; from: import("../memory/address.ts").Address; value: import("../memory/address.ts").Address; words: string; kind: string }>
/** The owner that holds a call's deliveries until the floor is free; false means it does not take them. */
export type FloorHold = Readonly<{ hold(delivery: HeldDelivery): boolean }>

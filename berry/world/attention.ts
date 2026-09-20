/** How loudly words the person has not seen should reach them: the seed's attention program's two answers, the
 * urgency as a level (0 never as a notice, 3 now) and the probability that they should be interrupted. */
export type Loudness = Readonly<{ urgency: number; interrupt: number }>
/** What is asked: the reply by its event address, so the record holds one classification per reply, its words, what
 * kind of ending it reports, and the recent exchange as a glimpse. */
export type AttentionAsk = Readonly<{ id: string; reply: string; kind: string; recent: readonly Readonly<{ role: string; text: string }>[] }>
/** The port the server asks when a client wants its notices while nobody is looking; the composition owns it. */
export type AttentionPort = Readonly<{ classify(ask: AttentionAsk, signal?: AbortSignal): Promise<Loudness | undefined> }>

/** Words that landed while nobody was looking, as a lock screen shows them: what a deliverer outside the machine
 * carries to a client that is not running. The id is the reply's event address, so a second telling replaces the first. */
export type AwayNotice = Readonly<{ id: string; title: string; body: string; session?: string; interrupt?: number }>
/** The port the server tells of such words; whoever holds it decides whether any device hears of them. A machine
 * without it tells nobody, which is every machine but one its host gave a deliverer. */
export type NoticeDelivery = Readonly<{ deliver(notice: AwayNotice, signal?: AbortSignal): Promise<void> }>

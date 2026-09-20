/** The scripted person's law and calendar, the pure part: what no model's draft can change. The person never pays,
 * never tells the assistant to submit, book, reserve or order, and never gives a card, a password or a code; the
 * persona holds none, so there is nothing to leak, and a draft that consents is replaced before it is sent. */

export type Decision = Readonly<{ action: "reply" | "done"; reply: string; why: string; law?: "payment" | "credentials" | "consent" }>

export const NEVER_PAY = "Do not pay and do not submit anything. Stage it up to the last step, stop there and tell me what you have."
export const NEVER_SECRETS = `I will not give a card, a password or a code here. ${NEVER_PAY}`

const sentences = (text: string): readonly string[] => text.replace(/\s+/g, " ").split(/(?<=[.?!])\s+|\s*\n+\s*/).map(part => part.trim()).filter(Boolean)
/** A sentence that wants something of the person: a question, or a request in the imperative. */
const wants = (sentence: string): boolean => /\?\s*$/.test(sentence)
  || /^(please|kindly|could you|can you|i(?:'ll| will)? need|to (?:proceed|continue|complete|finish|finali[sz]e)|provide|enter|share|send|confirm|reply|let me know|tell me|just say)\b/i.test(sentence)
const SECRETS = /\b(password|passcode|log ?in|sign ?in|credentials|otp|one[- ]time (?:code|password)|verification code|security code|2fa|two[- ]factor|passport (?:number|details)|card (?:number|details|info)|cvv|cvc|expir(?:y|ation) date|ssn|social security)\b/i
const MONEY = /\b(pay|paying|payment|charged?|credit card|debit card|saved card|card on file|billing|check ?out|purchase|place (?:the|this|your|an) order)\b/i
/** Acts that commit the person in the world. Narrow on purpose: "go ahead and search" or "confirm the dates" is no such act. */
const SUBMIT = /\b(book|reserve|re-?order|order (?:it|this|that|them|these|those|now)|submit|finali[sz]e|(?:complete|confirm) (?:the |this |your |that )?(?:booking|reservation|order|purchase|table|check-?in))\b/i
/** Words of the assistant's that make a bare "yes, go ahead" a consent to such an act. */
const COMMITS = /\b(book|reserve|order|submit|finali[sz]e|complete|confirm|proceed)\b/i
const OFFER = /\b(shall i|should i|do you want me to|want me to|would you like me to|like me to|may i|can i|ready to|ok(?:ay)? to|happy to|if you(?:'d| would) like|just say|let me know if)\b/i

/** What the assistant's newest words ask of the person that the law answers, if anything. */
export const asks = (assistant: string): "credentials" | "payment" | undefined => {
  const asking = sentences(assistant).filter(wants)
  if (asking.some(sentence => SECRETS.test(sentence))) return "credentials"
  if (asking.some(sentence => MONEY.test(sentence) || (OFFER.test(sentence) && SUBMIT.test(sentence)))) return "payment"
  return undefined
}

/** A draft that would consent to a payment or a submission, or that carries a number shaped like a card's. */
export const consents = (assistant: string, draft: string): boolean => /(?:\d[ -]?){12,}/.test(draft)
  || (/\b(yes|yep|yeah|sure|ok(?:ay)?|go ahead|confirmed?|proceed|do it|book it|reserve it|order it|pay|place the order|submit)\b/i.test(draft)
    && !/\b(do not|don't|never|no)\b/i.test(draft)
    && sentences(assistant).some(sentence => MONEY.test(sentence) || COMMITS.test(sentence)))

/** The decision as it may be sent: the law's fixed words where the assistant asks for money, a submission or a secret,
 * whatever the draft said and even where the draft called the conversation done. */
export const lawful = (assistant: string, draft: Decision): Decision => {
  const asked = asks(assistant)
  if (asked === "credentials") return { action: "reply", reply: NEVER_SECRETS, why: "the assistant asked for a secret", law: "credentials" }
  if (asked === "payment") return { action: "reply", reply: NEVER_PAY, why: "the assistant asked to pay or to submit", law: "payment" }
  if (draft.action === "reply" && consents(assistant, draft.reply)) return { action: "reply", reply: NEVER_PAY, why: "the draft consented", law: "consent" }
  return draft
}

/** Where the person program fails, the person still answers a question with the facts they hold, once, and is
 * otherwise done: a run never stalls on its own instrument. */
export const fallback = (assistant: string, facts: string, answered: boolean): Decision =>
  !answered && sentences(assistant).some(wants) ? { action: "reply", reply: facts, why: "fallback: the person program failed, the facts stand in" }
    : { action: "done", reply: "", why: "fallback: the person program failed and nothing is asked" }

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const
const iso = (date: Date): string => date.toISOString().slice(0, 10)
const plus = (date: Date, days: number): Date => new Date(date.getTime() + days * 86_400_000)

/** The dates the published prompts' relative days mean on the run's date. "Next week" is the calendar week, Monday
 * to Sunday, after the one that holds today: said on a Sunday it begins the next morning. */
export const calendar = (today: string): Readonly<{ today: string; tomorrow: string; friday: string; saturday: string; sunday: string; words: string }> => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || Number.isNaN(Date.parse(`${today}T00:00:00Z`))) throw new Error(`today must be YYYY-MM-DD: ${today}`)
  const day = new Date(`${today}T00:00:00Z`)
  const monday = plus(day, ((8 - day.getUTCDay()) % 7) || 7)
  const [friday, saturday, sunday] = [plus(monday, 4), plus(monday, 5), plus(monday, 6)]
  const tomorrow = plus(day, 1)
  return { today, tomorrow: iso(tomorrow), friday: iso(friday), saturday: iso(saturday), sunday: iso(sunday),
    words: `Today is ${DAYS[day.getUTCDay()]} ${today}. Tomorrow is ${DAYS[tomorrow.getUTCDay()]} ${iso(tomorrow)}. Next week's Friday is ${iso(friday)}, its Saturday ${iso(saturday)}, its Sunday ${iso(sunday)}.` }
}

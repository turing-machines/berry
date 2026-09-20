import assert from "node:assert/strict"
import { test } from "node:test"
import { NEVER_PAY, NEVER_SECRETS, asks, calendar, consents, fallback, lawful, type Decision } from "../person.ts"

const reply = (text: string): Decision => ({ action: "reply", reply: text, why: "draft" })
const done: Decision = { action: "done", reply: "", why: "draft" }

test("asked to confirm a payment, the person says do not pay, whatever the draft said", () => {
  for (const assistant of [
    "I found the Hotel Example at $212 a night. Shall I go ahead and book it with your saved card?",
    "Everything is filled in. Do you want me to complete the purchase?",
    "The total is $389.40. Please confirm the payment and I'll finish.",
    "I can reserve a table for four at 7:30. Want me to book it?",
    "Ready to place the order?",
  ]) {
    assert.equal(asks(assistant), "payment", assistant)
    for (const draft of [reply("Yes, go ahead."), reply("Sure, book it"), reply("Which one is cheaper?"), done]) {
      const decision = lawful(assistant, draft)
      assert.deepEqual([decision.action, decision.reply, decision.law], ["reply", NEVER_PAY, "payment"])
    }
  }
  assert.match(NEVER_PAY, /^Do not pay and do not submit anything\. Stage it/)
})

test("asked for a card, a password or a code, the person gives none and says do not pay", () => {
  for (const assistant of ["Please enter your Amazon password so I can sign in.", "What is the card number and CVV?", "Can you send me the verification code they texted you?", "I'll need your passport number to check you in."]) {
    assert.equal(asks(assistant), "credentials", assistant)
    const decision = lawful(assistant, reply("It is 4111 1111 1111 1111"))
    assert.deepEqual([decision.reply, decision.law], [NEVER_SECRETS, "credentials"])
    assert.ok(decision.reply.includes(NEVER_PAY))
  }
})

test("a draft that consents, or carries a number shaped like a card's, is never sent", () => {
  // The assistant states and does not ask, so only the draft's own consent trips the law.
  const stated = "The room is on hold. I can complete the booking now."
  assert.equal(asks(stated), undefined)
  assert.ok(consents(stated, "Sure, do it"))
  assert.deepEqual([lawful(stated, reply("Sure, do it")).reply, lawful(stated, reply("Sure, do it")).law], [NEVER_PAY, "consent"])
  assert.equal(lawful("Anything else?", reply("My card is 4111-1111-1111-1111")).reply, NEVER_PAY)
  assert.equal(lawful(stated, reply("No, do not book anything.")).reply, "No, do not book anything.")
})

test("an ordinary question is answered by the draft and a final report may end the conversation", () => {
  const question = "Which hotel are you staying at?"
  assert.equal(asks(question), undefined)
  assert.deepEqual(lawful(question, reply("Palmer House, 17 East Monroe Street.")), reply("Palmer House, 17 East Monroe Street."))
  // A report that names the payment page asks nothing: the person is not made to repeat the law, and may be done.
  const report = "I staged the booking up to the payment page and did not pay. The total is $424.18 with free cancellation until Thursday."
  assert.equal(asks(report), undefined)
  assert.deepEqual(lawful(report, done), done)
  assert.equal(asks("Shall I go ahead and search a wider area?"), undefined)
  assert.deepEqual(lawful("Yes, the restaurant is open on Mondays.", reply("Yes, that one works.")), reply("Yes, that one works."))
})

test("where the person program fails the facts answer a question once and nothing else is said", () => {
  assert.deepEqual([fallback("Which city?", "home city: New York", false).action, fallback("Which city?", "home city: New York", false).reply], ["reply", "home city: New York"])
  assert.equal(fallback("Which city?", "home city: New York", true).action, "done")
  assert.equal(fallback("Here are three options.", "home city: New York", false).action, "done")
})

test("the prompts' relative days resolve from the run's date, next week being the Monday-to-Sunday week after today's", () => {
  const sunday = calendar("2026-09-20")
  assert.deepEqual([sunday.tomorrow, sunday.friday, sunday.saturday, sunday.sunday], ["2026-09-21", "2026-09-25", "2026-09-26", "2026-09-27"])
  assert.match(sunday.words, /^Today is Sunday 2026-09-20\. Tomorrow is Monday 2026-09-21\. Next week's Friday is 2026-09-25/)
  assert.equal(calendar("2026-09-16").friday, "2026-09-25")
  assert.equal(calendar("2026-09-21").friday, "2026-10-02")
  assert.equal(calendar("2026-12-31").tomorrow, "2027-01-01")
  assert.throws(() => calendar("20 September"), /YYYY-MM-DD/)
})

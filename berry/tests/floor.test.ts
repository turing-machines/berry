import assert from "node:assert/strict"
import test from "node:test"
import { addressed, floor } from "../composition/floor.ts"

test("the floor: the person's words and unattributed words are the machine's to answer, anyone's that say its name too, and every other voice is context", () => {
  assert.equal(floor("owner", "what time is it"), "turn")
  assert.equal(floor(undefined, "what time is it"), "turn", "words no one attributed are the person's, as before")
  assert.equal(floor("other", "So there's potential for damage here."), "context")
  assert.equal(floor("unknown", "And"), "context", "a fragment the room could not place is the room's")
  assert.equal(floor("other", "Berry, what do you think?"), "turn")
  assert.equal(floor("unknown", "Бэрри, ты тут?"), "turn")
  assert.equal(floor("other", "берри слышишь"), "turn")
  assert.ok(addressed("hey berry!"))
  assert.ok(!addressed("a blueberry pie"), "the name inside another word is not an address")
  assert.ok(!addressed("Berryman arrived"), "nor at the head of another word")
})

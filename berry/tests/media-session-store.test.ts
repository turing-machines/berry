import assert from "node:assert/strict"
import test from "node:test"
import { MediaSessionStore, mirrorOf } from "../clients/app/src/media-session-store.ts"
import type { MediaSessionClient, MediaSessionState } from "../clients/app/src/media-session-client.ts"

/** A client the way the store sees one: it speaks its first state inside its constructor, as the real ones do. */
class FakeClient {
  readonly kind = "recording" as const
  readonly title = "Recording"
  readonly connectingWords = "Starting…"
  readonly stopLabel = "Stop"
  muted: boolean[] = []
  closed = 0
  readonly changed: (state: MediaSessionState) => void
  constructor(changed: (state: MediaSessionState) => void) { this.changed = changed; changed({ phase: "connecting" }) }
  mute(muted: boolean) { this.muted.push(muted) }
  close(error?: string) { this.closed++; this.changed({ phase: "ended", ...(error === undefined ? {} : { error }) }) }
}

test("the app holds one media session across the screens that show it: it begins, counts from activity, mutes, and ends only by its stop or its own ending", () => {
  let now = 1000
  const store = new MediaSessionStore(() => now)
  let changes = 0
  const unsubscribe = store.subscribe(() => { changes++ })
  assert.deepEqual(store.snapshot(), {})
  let client!: FakeClient
  store.open("http://machine", changed => { client = new FakeClient(changed); return client as unknown as MediaSessionClient })
  assert.equal(store.snapshot().session?.phase, "connecting", "what the client said inside its constructor is applied once it stands")
  assert.equal(store.snapshot().session?.server, "http://machine")
  assert.equal(store.snapshot().session?.began, undefined)
  now = 5000
  client.changed({ phase: "active" })
  assert.equal(store.snapshot().session?.began, 5000, "the clock counts from activity")
  now = 9000
  client.changed({ phase: "active" })
  assert.equal(store.snapshot().session?.began, 5000, "and keeps its start")
  store.mute(true)
  assert.deepEqual(client.muted, [true])
  assert.equal(store.snapshot().session?.muted, true)
  assert.deepEqual(mirrorOf(store.snapshot()), { kind: "recording", title: "Recording", connectingWords: "Starting…", stopLabel: "Stop", phase: "active", muted: true, began: 5000 }, "what the shell's bar mirrors: the face, the phase, the clock")
  // The screen that began it unmounts and another subscribes: the same session stands.
  unsubscribe()
  const first = store.snapshot()
  store.subscribe(() => {})
  assert.equal(store.snapshot(), first, "no screen holds the session; the app does")
  store.close()
  assert.equal(client.closed, 1)
  assert.deepEqual(store.snapshot(), {}, "a stop ends it with no words")
  assert.equal(mirrorOf(store.snapshot()), null)
  assert.ok(changes >= 3)
  // A session that ends on its own leaves the person its words; the next opening clears them.
  let second!: FakeClient
  store.open("http://machine", changed => { second = new FakeClient(changed); return second as unknown as MediaSessionClient })
  second.close("The recording reached its time limit and was saved.")
  assert.deepEqual(store.snapshot(), { error: "The recording reached its time limit and was saved." })
  // Beginning another session ends the one held; the old client's later words change nothing.
  let third!: FakeClient
  store.open("http://machine", changed => { third = new FakeClient(changed); return third as unknown as MediaSessionClient })
  let fourth!: FakeClient
  store.open("http://machine", changed => { fourth = new FakeClient(changed); return fourth as unknown as MediaSessionClient })
  assert.equal(third.closed, 1, "one session at a time")
  third.changed({ phase: "active" })
  assert.equal(store.snapshot().session?.phase, "connecting", "a replaced client's words change nothing")
  fourth.changed({ phase: "active" })
  assert.equal(store.snapshot().session?.phase, "active")
})

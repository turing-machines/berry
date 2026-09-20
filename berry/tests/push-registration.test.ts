import assert from "node:assert/strict"
import test from "node:test"
import { PushRegistration, tokenTag, type PushDoor, type PushSource } from "../clients/app/src/push.ts"

const TOKEN = "ExponentPushToken[scripted-device-AAAA]"
const ROTATED = "ExponentPushToken[scripted-device-BBBB]"

/** A token source and a Cloud door that do what the test says and remember what was asked of them. */
const scripted = (tokenless = false) => {
  const state = { token: tokenless ? undefined : TOKEN as string | undefined, asked: 0, calls: [] as string[], failing: false, offered: true, rotate: (): void => undefined, stopped: 0 }
  const source: PushSource = { platform: "android", token: async () => { state.asked++; return state.token },
    onRotate: listener => { state.rotate = listener; return () => { state.stopped++ } } }
  const door: PushDoor = {
    register: async (token, platform) => { if (state.failing) throw new Error("Could not reach Berry."); state.calls.push(`register ${token} ${platform}`); return state.offered },
    unregister: async () => { if (state.failing) throw new Error("Could not reach Berry."); state.calls.push("unregister") },
  }
  const log: string[] = []
  return { state, log, registration: new PushRegistration(source, door, line => log.push(line)) }
}
const ON = { signedIn: true, enabled: true }, OFF = { signedIn: true, enabled: false }, OUT = { signedIn: false, enabled: true }

test("the Cloud holds the device's token exactly while the person is signed in with notices on", async () => {
  const { state, log, registration } = scripted()
  await registration.sync(OUT)
  assert.deepEqual([state.calls, state.asked, registration.registered], [[], 0, false], "signed out, the system is asked nothing and the Cloud hears nothing")
  await registration.sync(ON)
  assert.deepEqual(state.calls, [`register ${TOKEN} android`])
  assert.equal(registration.registered, true)
  await registration.sync(); await registration.sync(ON)
  assert.deepEqual([state.calls.length, state.asked], [1, 1], "what already holds is not asked for again: a return to the app costs nothing")
  assert.ok(log.some(line => line.includes(tokenTag(TOKEN))) && !log.some(line => line.includes("scripted-device")), "the log tells two tokens apart and holds neither")

  await registration.sync(OFF)
  await registration.sync(OFF); await registration.sync()
  assert.deepEqual(state.calls.slice(1), ["unregister"], "switching off is said once")
  assert.equal(registration.registered, false)
  await registration.sync(ON)
  assert.deepEqual(state.calls.slice(2), [`register ${TOKEN} android`], "and switching on registers again")

  await registration.sync(OUT)
  assert.equal(state.calls.length, 3, "signing out says nothing: the Cloud drops the device with the sign-in that named it")
  assert.equal(registration.registered, false)
  await registration.sync(ON)
  assert.equal(state.calls.length, 4, "the next sign-in registers again")
})

test("a registration that failed is made at the next asking, and a rotated token replaces the old one", async () => {
  const { state, log, registration } = scripted()
  state.failing = true
  await registration.sync(ON)
  assert.equal(registration.registered, false)
  assert.ok(log.some(line => line.includes("Could not reach Berry.")), "the failure is a line in the log and never an exception in the app")
  state.failing = false
  await registration.sync()
  assert.deepEqual(state.calls, [`register ${TOKEN} android`])

  state.token = ROTATED
  state.rotate()
  await registration.sync()
  assert.deepEqual(state.calls, [`register ${TOKEN} android`, `register ${ROTATED} android`])
  registration.close()
  assert.equal(state.stopped, 1)
})

test("a device without a token, and a Cloud without push, are asked for nothing", async () => {
  const none = scripted(true)
  await none.registration.sync(ON)
  assert.deepEqual([none.state.calls, none.registration.registered], [[], false], "leave refused or a build without the push service: the Cloud hears nothing")
  none.state.token = TOKEN
  await none.registration.sync()
  assert.deepEqual(none.state.calls, [`register ${TOKEN} android`], "leave given later is found at the next return to the app")

  const unoffered = scripted()
  unoffered.state.offered = false
  await unoffered.registration.sync(ON)
  await unoffered.registration.sync(); await unoffered.registration.sync()
  assert.deepEqual([unoffered.state.calls.length, unoffered.state.asked, unoffered.registration.registered], [1, 1, false], "a Cloud that offers no push is asked once")
})

test("a switch flipped twice settles at the last word", async () => {
  const flicked = scripted()
  void flicked.registration.sync(ON)
  void flicked.registration.sync(OFF)
  await flicked.registration.sync(ON)
  assert.deepEqual(flicked.state.calls, [`register ${TOKEN} android`], "each settling reads the standing as it is then: a flick the Cloud never heard of costs it nothing")
  assert.equal(flicked.registration.registered, true)

  const { state, registration } = scripted()
  void registration.sync(ON)
  await registration.sync(OFF)
  assert.equal(registration.registered, false, "off said while the registration was on its way still wins")
  assert.equal(state.calls.at(-1), "unregister")
})

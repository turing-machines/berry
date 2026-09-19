import assert from "node:assert/strict"
import test from "node:test"
import { PhoneLink, phones, type AdbRun } from "../scripts/phone-link.ts"

const listing = (state: string): string => `List of devices attached\r\nSERIAL1         ${state} product:tokay model:Pixel_9 device:tokay transport_id:6\r\n\r\n`

test("adb's device list reads as phones, Windows line ends and all", () => {
  assert.deepEqual(phones(listing("device")), [{ serial: "SERIAL1", state: "device", model: "Pixel 9" }])
  assert.deepEqual(phones("List of devices attached\n\n"), [])
})

test("the phone's road is restored whenever adb lost it, and a thing is said once", async () => {
  const calls: string[] = []
  const lines: string[] = []
  let state = "device"
  let roads = ""
  const run: AdbRun = async args => {
    calls.push(args.join(" "))
    if (args[0] === "devices") return listing(state)
    if (args.includes("--list")) return roads
    if (args.includes("reverse")) roads = "UsbFfs tcp:8788 tcp:8788\n"
    return ""
  }
  const link = new PhoneLink(run, 8788, line => lines.push(line))
  await link.tick()
  await link.tick()
  assert.equal(calls.filter(call => call === "-s SERIAL1 reverse tcp:8788 tcp:8788").length, 1)
  assert.deepEqual(lines, ["phone: Pixel 9 reaches this computer's port 8788 on its own 127.0.0.1, over the cable"])
  roads = "" // The transport was replaced: adb holds no road for it.
  await link.tick()
  assert.equal(calls.filter(call => call === "-s SERIAL1 reverse tcp:8788 tcp:8788").length, 2)
  assert.equal(lines.length, 2)
  state = "unauthorized"
  await link.tick()
  await link.tick()
  assert.equal(lines.at(-1), "phone: Pixel 9 asks to allow USB debugging: confirm it on the phone")
  assert.equal(lines.length, 3)
})

test("an offline phone is reconnected, and adb is restarted when that does not bring it back or adb stops answering", async () => {
  const calls: string[] = []
  let clock = 0
  let answers = true
  const run: AdbRun = async args => {
    calls.push(args.join(" "))
    if (args[0] === "devices") { if (!answers) throw new Error("timeout"); return listing("offline") }
    return ""
  }
  const link = new PhoneLink(run, 8788, () => {}, () => clock)
  await link.tick()
  assert.equal(calls.at(-1), "reconnect offline")
  clock = 31_000
  await link.tick()
  assert.equal(calls.at(-1), "kill-server")
  answers = false
  calls.length = 0
  await link.tick()
  assert.deepEqual(calls, ["devices -l"])
  await link.tick()
  assert.equal(calls.at(-1), "kill-server")
})

test("a plugged phone is taken onto Wi-Fi once, both roads are held, and the remembered address is connected when adb lost it", async () => {
  const calls: string[] = []
  let tcp = ""
  let remembered: string | undefined
  let listed = listing("device")
  const run: AdbRun = async args => {
    calls.push(args.join(" "))
    if (args[0] === "devices") return listed
    if (args.includes("--list")) return "UsbFfs tcp:8788 tcp:8788\n"
    if (args.at(-1) === "addr") return "1: lo: <LOOPBACK,UP>\n    inet 127.0.0.1/8 scope host lo\n48: wlan1: <BROADCAST,UP>\n    inet 192.168.1.23/24 brd 192.168.1.255 scope global wlan1\n"
    if (args.includes("service.adb.tcp.port")) return `${tcp}\n`
    if (args.includes("tcpip")) tcp = "5555"
    return ""
  }
  const link = new PhoneLink(run, [8788, 8790], () => {}, Date.now, { remembered: () => remembered, remember: address => { remembered = address } })
  await link.tick()
  assert.ok(calls.includes("-s SERIAL1 reverse tcp:8790 tcp:8790") && !calls.includes("-s SERIAL1 reverse tcp:8788 tcp:8788"))
  assert.ok(calls.includes("-s SERIAL1 tcpip 5555"))
  assert.equal(remembered, "192.168.1.23:5555")
  calls.length = 0
  await link.tick()
  assert.ok(!calls.includes("-s SERIAL1 tcpip 5555"))
  listed = "List of devices attached\n\n" // The cable is out and adb was restarted: the address is tried again.
  calls.length = 0
  for (let at = 0; at < 5; at++) await link.tick()
  assert.ok(calls.includes("connect 192.168.1.23:5555"))
})

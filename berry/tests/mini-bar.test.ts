import assert from "node:assert/strict"
import test from "node:test"
import { MiniBar, mirrorOf } from "../clients/desktop/mini-bar.cjs"

class FakeContents {
  sent: [string, unknown][] = []
  send(channel: string, value: unknown) { this.sent.push([channel, value]) }
}
class FakeWindow {
  static made: FakeWindow[] = []
  options: Record<string, unknown>
  bounds: { x: number; y: number; width: number; height: number }
  visible = false
  destroyed = false
  level: string | undefined
  workspaces: unknown
  ignored: [boolean, unknown][] = []
  listeners = new Map<string, () => void>()
  loaded: string | undefined
  webContents = new FakeContents()
  constructor(options: Record<string, unknown>) {
    this.options = options
    this.bounds = { x: 0, y: 0, width: options["width"] as number, height: options["height"] as number }
    FakeWindow.made.push(this)
  }
  setAlwaysOnTop(_flag: boolean, level: string) { this.level = level }
  setVisibleOnAllWorkspaces(_visible: boolean, options: unknown) { this.workspaces = options }
  on(name: string, listener: () => void) { this.listeners.set(name, listener) }
  loadURL(url: string) { this.loaded = url; return Promise.resolve() }
  setBounds(bounds: Partial<FakeWindow["bounds"]>) { this.bounds = { ...this.bounds, ...bounds } }
  getBounds() { return this.bounds }
  showInactive() { this.visible = true }
  hide() { this.visible = false }
  isVisible() { return this.visible }
  isDestroyed() { return this.destroyed }
  destroy() { this.destroyed = true }
  setIgnoreMouseEvents(ignore: boolean, options: unknown) { this.ignored.push([ignore, options]) }
}
const screen = { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }) }
const mirror = { kind: "recording" as const, title: "Recording", connectingWords: "Starting…", stopLabel: "Stop", phase: "active" as const, muted: false, began: 5000 }

const fixture = (platform: string, stored?: { x: number; y: number }) => {
  FakeWindow.made = []
  let present = true
  const saved: { x: number; y: number }[] = []
  const controls: string[] = []
  const bar = new MiniBar({ BrowserWindow: FakeWindow as unknown as MiniBarWindow, screen, platform, preload: "/preload.cjs", url: "berry://app/index.html?minibar",
    state: { read: () => stored, write: position => { saved.push(position) } }, attention: () => present, anchor: () => ({ x: 100, y: 100, width: 800, height: 600 }), control: action => { controls.push(action) } })
  return { bar, saved, controls, setPresent: (value: boolean) => { present = value }, window: () => FakeWindow.made[0]! }
}
type MiniBarWindow = ConstructorParameters<typeof MiniBar>[0]["BrowserWindow"]

test("the floating bar shows while a session stands and the person cannot see the main window, shaped by its pill and remembering where it was", () => {
  const f = fixture("darwin")
  bar: {
    f.bar.session(mirror)
    assert.equal(FakeWindow.made.length, 0, "a session the person can see in the window needs no bar")
    f.setPresent(false); f.bar.refresh()
    const window = f.window()
    assert.equal(window.visible, true, "the window is hidden: the bar floats")
    assert.equal(window.loaded, "berry://app/index.html?minibar")
    assert.equal(window.options["transparent"], true); assert.equal(window.options["frame"], false); assert.equal(window.options["resizable"], false)
    assert.equal(window.options["hasShadow"], false); assert.equal(window.options["skipTaskbar"], true); assert.equal(window.options["type"], "panel", "a non-activating panel on macOS")
    assert.equal(window.level, "screen-saver", "over full-screen apps and the Dock")
    assert.deepEqual(window.workspaces, { visibleOnFullScreen: true })
    assert.deepEqual(window.bounds, { x: 1920 - 360 - 16, y: 16, width: 360, height: 76 }, "at first the top right corner of the main window's display")
    f.bar.size({ width: 412, height: 80 })
    assert.deepEqual(window.bounds, { x: 1920 - 412 - 16, y: 16, width: 412, height: 80 }, "the window is the pill's own size")
    f.bar.size({ width: 10, height: 10 })
    assert.equal(window.bounds.width, 412, "an impossible size changes nothing")
    f.bar.hover(true); f.bar.hover(false)
    assert.deepEqual(window.ignored, [[false, { forward: true }], [true, { forward: true }]], "clicks land on the pill and pass through the room around it")
    window.bounds = { ...window.bounds, x: 300, y: 400 }; window.listeners.get("moved")!()
    assert.deepEqual(f.saved, [{ x: 300, y: 400 }], "where it was dragged is remembered")
    f.bar.ready(window.webContents)
    assert.deepEqual(window.webContents.sent.at(-1), ["media:session", mirror], "the page asks for the session it may have missed while loading")
    f.bar.control("mute"); f.bar.control("open"); f.bar.control("bogus")
    assert.deepEqual(f.controls, ["mute", "open"])
    f.bar.session({ ...mirror, muted: true })
    assert.deepEqual(window.webContents.sent.at(-1), ["media:session", { ...mirror, muted: true }], "every change reaches the bar")
    f.setPresent(true); f.bar.refresh()
    assert.equal(window.visible, false, "the main window is back: the bar goes")
    f.setPresent(false); f.bar.refresh()
    assert.equal(window.visible, true)
    assert.deepEqual({ x: window.bounds.x, y: window.bounds.y }, { x: 300, y: 400 }, "and comes back where it was")
    f.bar.session(null)
    assert.equal(window.visible, false, "the session ended: the bar goes")
    f.bar.close()
    assert.equal(window.destroyed, true)
  }
  const w = fixture("win32", { x: 5000, y: -50 })
  w.setPresent(false); w.bar.session(mirror)
  const window = w.window()
  assert.equal(window.options["type"], undefined); assert.equal(window.level, "pop-up-menu", "over the taskbar on Windows"); assert.equal(window.workspaces, undefined)
  assert.deepEqual({ x: window.bounds.x, y: window.bounds.y }, { x: 1920 - 360, y: 0 }, "a remembered place off the screen is kept on it")
})

test("what the main page says of its session is a mirror or nothing, never words that are not a session's", () => {
  assert.equal(mirrorOf(null), null)
  assert.deepEqual(mirrorOf(mirror), mirror)
  assert.deepEqual(mirrorOf({ ...mirror, began: undefined }), { kind: "recording", title: "Recording", connectingWords: "Starting…", stopLabel: "Stop", phase: "active", muted: false })
  assert.equal(mirrorOf({ ...mirror, kind: "movie" }), undefined)
  assert.equal(mirrorOf({ ...mirror, phase: "ended" }), undefined)
  assert.equal(mirrorOf("recording"), undefined)
  assert.equal(mirrorOf({ ...mirror, title: "x".repeat(65) }), undefined)
})

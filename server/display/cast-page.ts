/**
 * §12: the cast viewer page — MACHINE-authored trusted glass, served
 * by the cast door itself so every cast view gets one identical,
 * audited viewer: frames in over SSE, direct input out, geometry
 * declared from the content box, the user's focus heartbeat while
 * focused, per-frame acknowledgment for the presentation proof. All
 * routes are relative to the page's own /cast/<view token>/ base;
 * nothing here holds an address.
 */

import { USER_FOCUS_TTL_MS } from "../../machine/display/focus.ts"

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/** The heartbeat DERIVES from the claim window — half of it, so two
 * beats always land inside one TTL; a second spelling of the pace
 * once held only by luck against the machine's expiry. */
const HEARTBEAT_MS = Math.floor(USER_FOCUS_TTL_MS / 2)

export const castPage = (title: string): string => `<!doctype html>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; background: #101014; }
  #view { display: block; outline: none; }
  #badge { position: fixed; top: 8px; right: 8px; padding: 4px 10px; border-radius: 4px; font: 12px system-ui, sans-serif; color: #fff; background: rgba(40, 40, 48, 0.85); display: none; }
</style>
<img id="view" tabindex="0" draggable="false" alt="">
<div id="badge"></div>
<script>
  'use strict'
  const base = location.pathname
  const view = document.getElementById('view')
  const badge = document.getElementById('badge')
  let holder = null
  const post = (route, body) => fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => undefined)
  const show = (text) => { badge.textContent = text; badge.style.display = text === '' ? 'none' : 'block' }
  const geometry = () => post('geometry', { width: Math.max(1, Math.floor(innerWidth)), height: Math.max(1, Math.floor(innerHeight)) })
  let resizeTimer
  addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(geometry, 200) })
  geometry()
  const source = new EventSource(base + 'stream')
  source.addEventListener('frame', (event) => {
    const frame = JSON.parse(event.data)
    view.width = frame.width
    view.height = frame.height
    view.onload = () => requestAnimationFrame(() => post('ack', { seq: frame.seq }))
    view.src = 'data:' + (frame.mediaType || 'image/jpeg') + ';base64,' + frame.data
  })
  source.addEventListener('status', (event) => {
    holder = JSON.parse(event.data).holder
    show(holder === 'model' ? 'agent is operating' : '')
  })
  source.addEventListener('end', () => { source.close(); show('ended') })
  source.onerror = () => show('disconnected')
  source.onopen = () => show(holder === 'model' ? 'agent is operating' : '')
  let focusTimer
  // §12.11: the heartbeat states PRESENCE — it renews the claim real
  // input created (the input posts below claim server-side); a page
  // that merely gained window focus never claims by itself.
  const presence = () => post('focus', { present: true })
  const holdFocus = () => { presence(); clearInterval(focusTimer); focusTimer = setInterval(presence, ${HEARTBEAT_MS}) }
  const dropFocus = () => { clearInterval(focusTimer); focusTimer = undefined; post('focus', { present: false }) }
  addEventListener('focus', holdFocus)
  addEventListener('blur', dropFocus)
  if (document.hasFocus()) holdFocus()
  const modifiers = (event) => (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0)
  const buttonName = ['left', 'middle', 'right', 'back', 'forward']
  const mouse = (type, event, extra) => post('input', Object.assign({
    kind: 'mouse',
    type,
    x: Math.floor(event.offsetX),
    y: Math.floor(event.offsetY),
    button: buttonName[event.button] ?? 'none',
    buttons: event.buttons,
    clickCount: type === 'mousePressed' || type === 'mouseReleased' ? Math.max(1, event.detail) : 0,
    modifiers: modifiers(event),
  }, extra ?? {}))
  view.addEventListener('pointerdown', (event) => { view.focus(); mouse('mousePressed', event) })
  view.addEventListener('pointerup', (event) => mouse('mouseReleased', event))
  let lastMove = 0
  view.addEventListener('pointermove', (event) => {
    const now = Date.now()
    if (now - lastMove > 33) { lastMove = now; mouse('mouseMoved', event) }
  })
  view.addEventListener('wheel', (event) => {
    event.preventDefault()
    mouse('mouseWheel', event, { deltaX: Math.floor(event.deltaX), deltaY: Math.floor(event.deltaY) })
  }, { passive: false })
  view.addEventListener('contextmenu', (event) => event.preventDefault())
  addEventListener('keydown', (event) => {
    event.preventDefault()
    post('input', { kind: 'key', type: 'keyDown', key: event.key, code: event.code, text: event.key.length === 1 ? event.key : event.key === 'Enter' ? '\\r' : '', modifiers: modifiers(event) })
  })
  addEventListener('keyup', (event) => {
    event.preventDefault()
    post('input', { kind: 'key', type: 'keyUp', key: event.key, code: event.code, modifiers: modifiers(event) })
  })
</script>`

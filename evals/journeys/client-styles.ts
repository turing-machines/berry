import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import {settings} from '../../tests/fixtures/client-navigation.ts'

// A style is the whole design and the color theme only picks its palette. The
// default style fills a selected entry and fades the window bar; Minimalism
// marks the selected entry by its ink alone, lays the bar flat on the window
// ground and sets text in its own typeface. The choice survives a reload.
export default async function run(session: DesktopSession) {
  const {page, expect} = session
  await session.connectLocal()
  await page.setViewportSize({width: 1280, height: 900})
  const home = page.getByRole('button', {name: 'Home', exact: true})
  const general = page.getByRole('button', {name: 'General', exact: true})
  const fill = (button: typeof home) => button.evaluate(node => getComputedStyle(node).backgroundColor)
  const bar = () => page.locator('#window-bar').evaluate(node => getComputedStyle(node).backgroundImage)
  // The entry's label, not its glyph, which is drawn in the icon font.
  const typeface = () => home.evaluate(node => getComputedStyle([...node.querySelectorAll('[dir]')].find(element => element.textContent === 'Home') ?? node).fontFamily)
  const choose = async (...names: string[]) => {
    await settings(page)
    await general.click()
    for (const name of names) await page.getByRole('button', {name, exact: true}).click()
  }
  const observe = async () => ({homeFill: await fill(home), bar: await bar(), typeface: await typeface()})

  await choose('Berry', 'Light')
  const berrySettings = await fill(general)
  await home.click()
  const berry = await observe()
  assert.notEqual(berry.homeFill, 'rgba(0, 0, 0, 0)', 'The default style fills the selected entry')
  assert.notEqual(berrySettings, 'rgba(0, 0, 0, 0)', 'The default style fills the selected settings section')
  assert.match(berry.bar, /gradient/)
  await session.evidence.save('berry-light.png', await page.screenshot(), 'image/png')

  await choose('Minimalism')
  const minimalSettings = await fill(general)
  await session.evidence.save('minimalism-settings-light.png', await page.screenshot(), 'image/png')
  await home.click()
  await expect.poll(() => fill(home)).toBe('rgba(0, 0, 0, 0)')
  const light = await observe()
  assert.equal(minimalSettings, 'rgba(0, 0, 0, 0)', 'A selected section is marked by ink, not a fill')
  assert.equal(light.bar, 'none', 'The window bar lies flat, without a gradient')
  assert.match(light.typeface, /^Inter\b/)
  await session.evidence.save('minimalism-light.png', await page.screenshot(), 'image/png')

  await choose('Dark')
  await home.click()
  const dark = await observe()
  await session.evidence.save('minimalism-dark.png', await page.screenshot(), 'image/png')
  await page.reload()
  await expect.poll(bar).toBe('none')
  const reloaded = await observe()

  await choose('Berry')
  await home.click()
  await expect.poll(bar).toMatch(/gradient/)
  await session.evidence.json('result', {berry, berrySettings, minimalSettings, light, dark, reloaded, restored: await observe()})
}

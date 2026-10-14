import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'

/** Observe every painted frame, including the virtualizer's delayed resize follow. */
export async function inspectCodeExpansion(session: DesktopSession) {
  const {page, expect} = session, code = page.locator('[data-code-block]').filter({hasText: 'typescript'}).first()
  await code.getByRole('button', {name: 'Show all 48 lines', exact: true}).evaluate(button => {
    button.addEventListener('click', () => {
      const block = button.closest('figure')!, audit = {before: block.getBoundingClientRect().y, frames: [] as number[]}
      Object.assign(window, {codeExpansionAudit: audit})
      const sample = () => {audit.frames.push(block.getBoundingClientRect().y); if (audit.frames.length < 12) requestAnimationFrame(sample)}
      requestAnimationFrame(sample)
    }, {once: true, capture: true})
  })
  await code.getByRole('button', {name: 'Show all 48 lines', exact: true}).click()
  await expect(code.locator('pre')).toContainText('value48')
  await page.waitForFunction(() => (window as unknown as {codeExpansionAudit: {frames: number[]}}).codeExpansionAudit.frames.length === 12)
  const audit = await page.evaluate(() => (window as unknown as {codeExpansionAudit: {before: number; frames: number[]}}).codeExpansionAudit)
  await session.evidence.json('code-expansion-anchor', audit)
  assert.ok(audit.frames.every(y => Math.abs(y - audit.before) <= 2), 'Expanding code preserves the reader on every painted frame')
  await code.getByRole('button', {name: 'Collapse code', exact: true}).click()
}

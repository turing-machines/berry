import type {Page as ClientPage} from '../../clients/app/node_modules/playwright-core/index.js'
import type {Page as HarnessPage} from 'playwright-core'

type Page = ClientPage | HarnessPage

export async function settings(page: Page) {
  await page.getByTestId('taskbar').waitFor()
  if (await page.getByRole('button', {name: 'Account menu', exact: true}).count()) {
    await page.getByRole('button', {name: 'Account menu', exact: true}).click()
    await page.getByRole('menuitem', {name: 'Settings', exact: true}).click()
  } else await page.getByRole('button', {name: 'Settings', exact: true}).click()
}

export async function allAgents(page: Page) {
  await page.getByTestId('taskbar').getByRole('button', {name: 'Agents', exact: true}).click()
}

export async function history(page: Page) {
  await page.getByTestId('taskbar').getByRole('button', {name: 'History', exact: true}).click()
}

export async function options(page: Page) {
  await page.getByRole('button', {name: 'Agent menu', exact: true}).click()
}

// Select an existing view; this helper cannot launch a replacement instance.
export async function switchTo(page: Page, title: string) {
  await page.getByTestId('taskbar').waitFor()
  const entry = page.getByTestId('taskbar').getByRole('button', {name: `Switch to ${title}`, exact: true})
  await entry.scrollIntoViewIfNeeded()
  await entry.click()
}

export async function startupView(page: Page) {
  await page.getByRole('button', {name: 'Home', exact: true}).waitFor()
  await page.getByRole('button', {name: 'Home', exact: true}).click()
}

import type {Page, expect as Expect} from '../../clients/app/node_modules/@playwright/test/index.js'

export async function builderWorkbenchUI(page: Page, expect: typeof Expect, screenshot: (name: string) => Promise<unknown>, releaseVerification: () => void) {
  const composer = page.locator('#workspace-main:visible').getByRole('textbox', {name:'Message',exact:true})
  const panel = page.locator('#workspace-dock:visible')
  await expect(composer).toBeVisible()
  await expect(page.getByRole('button', {name:'Development review',exact:true})).toHaveCount(0)
  // Before any result the conversation offers its workspace as Code.
  await page.getByRole('button', {name:'Code',exact:true}).click()
  await expect(panel.getByRole('button', {name:'Preview',exact:true})).toHaveCount(0)
  await expect(panel.getByText('Select a file to read it.',{exact:true})).toBeVisible()
  await panel.getByRole('button', {name:'Close side panel',exact:true}).click()
  await composer.fill('Create and install a sample site that shows its name.')
  await composer.press('Enter')
  // The served candidate attaches to this conversation and names the panel.
  const project = page.getByRole('button', {name:'Sample site',exact:true})
  await expect(project).toBeVisible({timeout:60000})
  await project.click()
  await panel.getByRole('button', {name:'Code',exact:true}).click()
  const files = panel.getByLabel('Workspace files',{exact:true})
  await files.getByRole('button', {name:'sample',exact:true}).click()
  await files.getByRole('button', {name:'program',exact:true}).click()
  await files.getByRole('button', {name:'index.html',exact:true}).click()
  const code = panel.getByRole('region', {name:'html code',exact:true})
  await expect(code).toContainText('<h1>Sample site</h1>')
  await expect(code.locator('.hljs-tag').first()).toBeVisible()
  await screenshot('code.png')
  // The finished result takes the panel; Code keeps its open file meanwhile.
  releaseVerification()
  const site = panel.frameLocator('iframe[title="Sample site"]')
  await expect(site.getByRole('heading', {name:'Sample site',exact:true})).toBeVisible({timeout:60000})
  await expect(code).toBeHidden()
  await screenshot('preview.png')
  await panel.getByRole('button', {name:'Code',exact:true}).click()
  await expect(code).toContainText('<h1>Sample site</h1>')
  // A phone-width panel shows the file or the list, never both squeezed.
  await page.setViewportSize({width:480,height:900})
  await expect(panel.getByRole('button', {name:'Files',exact:true})).toBeVisible()
  await expect(code).toBeVisible()
  await screenshot('narrow.png')
  await panel.getByRole('button', {name:'Files',exact:true}).click()
  await expect(files.getByRole('button', {name:'index.html',exact:true})).toBeVisible()
}

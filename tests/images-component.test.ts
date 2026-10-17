import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {randomBytes} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import sharp from 'sharp'
import {ImagesComponent} from '../components/images/component.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'

test('images.convert writes a resized, rotated, cropped and converted copy and leaves its source as it is', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-images-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const png = await sharp(randomBytes(1600 * 800 * 3), {raw: {width: 1600, height: 800, channels: 3}}).png().toBuffer()
  await writeFile(join(root, 'photo.png'), png)
  const component = new ImagesComponent({workspace: new Workspace(root), clock: new SystemClock(), environment: {}},
    {id: 'images', version: 1, selection: {package: ImagesComponent.package, enabled: true, dependencies: {}}})
  const [binding] = (await component.start()).bindings!
  assert.ok(binding && 'tool' in binding && binding.tool.definition.name === 'images.convert')
  const call = {id: 'convert', signal: new AbortController().signal}
  const web = await binding.tool.execute({path: 'photo.png', output: 'site/photo.webp', format: 'webp', maxWidth: 800, quality: 70}, call)
  assert.equal(web.isError, false, JSON.stringify(web.content))
  const written = await readFile(join(root, 'site/photo.webp'))
  assert.deepEqual(await sharp(written).metadata().then(({format, width, height}) => ({format, width, height})), {format: 'webp', width: 800, height: 400})
  assert.deepEqual((web.content as any).path, 'site/photo.webp')
  assert.equal((web.content as any).bytes, written.length)
  assert.deepEqual(await readFile(join(root, 'photo.png')), png, 'The source stays as it is')
  const turned = await binding.tool.execute({path: 'photo.png', output: 'turned.jpg', format: 'jpeg', rotate: 90, crop: {left: 0, top: 0, width: 400, height: 300}}, call)
  assert.equal(turned.isError, false, JSON.stringify(turned.content))
  assert.deepEqual([(turned.content as any).width, (turned.content as any).height, (turned.content as any).mediaType], [400, 300, 'image/jpeg'])
  assert.match(String((await binding.tool.execute({path: 'photo.png', output: 'site/photo.webp', format: 'png'}, call)).content), /absent destination/)
  await writeFile(join(root, 'broken.png'), 'not an image')
  assert.match(String((await binding.tool.execute({path: 'broken.png', output: 'broken.jpg', format: 'jpeg'}, call)).content), /could not be converted/)
})

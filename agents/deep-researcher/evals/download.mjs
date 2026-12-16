/**
 * Download a document from the case corpus.
 * @param {{url: string, filename: string, [key: string]: unknown}} argument
 */
export async function download(argument, ctx) {
  const {url, filename} = argument
  async function call(pending) {
    const result = await (await pending).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const {pages} = await call(ctx.call('fixture_input', {}))
  const page = pages.find(item => item.url === url)
  if (!page) throw new Error('Document not found: ' + url)
  const location = {path: ctx.id.replaceAll(/[^a-zA-Z0-9-]/g, '-')}
  const {version} = await call(ctx.call('files_write', {...location, content: page.text}))
  try {
    const {version: sha256, ...file} = await call(ctx.call('files_retain', {...location, filename, mediaType: page.mediaType ?? 'text/plain'}, {permissions: ['files_retain', 'content_retain']}))
    return {...file, sha256, url}
  } finally {await call(ctx.call('files_delete', {...location, version}))}
}

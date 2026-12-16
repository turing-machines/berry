export async function use(pending) {
  const outcome = await (await pending).wait()
  if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome))
  return outcome.value
}

export function retainLedger(ctx, path) {
  return use(ctx.call('files_retain', {path, filename: 'ledger.sqlite', mediaType: 'application/vnd.sqlite3'}, {permissions: ['files_retain', 'content_retain']}))
}

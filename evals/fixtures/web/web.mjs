/**
 * Exercise a granted web operation through ordinary native execution.
 * @param {{operation: "mcp_tools_list" | "mcp_tools_call" | "web_download" | "web_fetch" | "web_preview", args: object}} input
 */
export async function web(input, ctx) {
  const pending = input.operation === 'web_download'
    ? ctx.call('web_download', input.args, {permissions: ['web_download', 'content_retain']})
    : ctx.call(input.operation, input.args)
  const result = await (await pending).wait()
  if (result.status !== 'completed') throw new Error(JSON.stringify(result))
  return result.value
}

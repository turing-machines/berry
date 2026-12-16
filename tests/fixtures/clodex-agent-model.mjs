const send = globalThis.fetch
let rateLimits = 0

const stop = content => ({finish: 'stop', delta: {content}})
const toolCall = (id, name, args) => ({finish: 'tool_calls', delta: {content: '', tool_calls: [
  {index: 0, id, type: 'function', function: {name, arguments: JSON.stringify(args)}},
]}})
const toolCalls = list => ({finish: 'tool_calls', delta: {content: '', tool_calls: list.map(([id, name, args], index) => (
  {index, id, type: 'function', function: {name, arguments: JSON.stringify(args)}}
))}})

globalThis.fetch = async (resource, init) => {
  if (String(resource) !== 'https://openrouter.ai/api/v1/chat/completions') return send(resource, init)
  const {model, messages, tools, reasoning} = JSON.parse(init.body)
  const names = (tools ?? []).map(tool => tool.function.name)
  const findTool = suffix => names.find(name => name === suffix || name.endsWith('_' + suffix) || name.endsWith(suffix))
  const toolMessages = messages.filter(message => message.role === 'tool')
  const isReview = !findTool('files_edit') && !findTool('computer_exec')

  let response
  if (isReview) {
    if (names.some(name => /write|edit|delete|exec|command|web_/.test(name))) {
      throw new Error('Reviewer received mutation/execution capability: ' + JSON.stringify(names))
    }
    if (!toolMessages.length) {
      response = toolCall('r1', 'files_read_text', {path: 'math.mjs'})
    } else {
      const read = JSON.parse(toolMessages.at(-1).content).value
      response = stop(read.content.includes('return a + b\n') && !read.content.includes('+ 1')
        ? 'No issues found in math.mjs.' : 'Bug still present in math.mjs.')
    }
  } else {
    const userMessages = messages.filter(turn => turn.role === 'user')
    let input = JSON.parse(userMessages[0].content)
    for (let i = userMessages.length - 1; i >= 1; i--) {
      try {
        const parsed = JSON.parse(userMessages[i].content)
        if (Array.isArray(parsed?.userInput) && parsed.userInput.at(-1)?.messages) {
          input = parsed.userInput.at(-1)
          break
        }
      } catch {}
    }
    const prompt = input.messages.at(-1)
    const lastUserIdx = messages.findLastIndex(m => m.role === 'user')
    const turnToolMessages = messages.slice(lastUserIdx).filter(m => m.role === 'tool')
    const activeToolMessages = turnToolMessages.length ? turnToolMessages
      : messages.slice(messages.findLastIndex(m => m.role === 'user' && (() => {try {const p = JSON.parse(m.content); return Array.isArray(p?.userInput) || Array.isArray(p?.messages)} catch {return false}})())).filter(m => m.role === 'tool')
    if (prompt === 'Retry then Fix math.mjs' && rateLimits++ < 5)
      return Response.json({error: {code: 429, message: 'Rate limited'}}, {status: 429, headers: {'retry-after': '1'}})
    if (prompt === 'Payment required')
      return Response.json({error: {code: 402, message: 'Payment required'}}, {status: 402})
    if (prompt === 'Wait forever') {
      await new Promise((_, reject) => {
        if (init.signal?.aborted) {reject(init.signal.reason); return}
        init.signal?.addEventListener('abort', () => reject(init.signal.reason), {once: true})
      })
    }
    if (prompt === 'Stream drop') {
      const cause = Object.assign(new Error('socket closed'), {code: 'UND_ERR_SOCKET'})
      const terminated = new TypeError('terminated', {cause})
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({id: 'drop-1', model, choices: [{index: 0, delta: {role: 'assistant', content: 'Partial '}, finish_reason: null}]}) + '\n\n'))
          controller.error(terminated)
        },
      }), {headers: {'content-type': 'text/event-stream'}})
    }
    if (prompt === 'Echo model config') {
      response = stop(`model=${model} effort=${reasoning?.effort ?? 'default'}`)
    } else if (prompt === 'Large tool output') {
      if (activeToolMessages.length === 0) {
        response = toolCalls([
          ['lg1', 'files_inspect', {path: 'math.mjs'}],
          ['lg-dir', 'files_inspect', {path: '.'}],
          ['lg2', 'computer_exec', {command: process.execPath, args: ['-e', 'console.log("x".repeat(20000) + "\\nTAIL_MARKER_20KB")']}],
          ['lg3', 'web_fetch', {url: 'about:blank'}],
          ['lg4', 'web_fetch', {url: 'data:,example'}],
        ])
      } else {
        response = stop('Large output inspected cleanly.')
      }
    } else if (prompt === 'Multiline tools') {
      if (activeToolMessages.length === 0) {
        response = toolCalls([
          ['m1', 'computer_exec', {command: process.execPath, args: ['-e', '// first\nconst fn_many_leak = 1\n// 运行\nsetTimeout(() => console.log("tab:\\tok\\r\\x1b[2J\\x1b[5Bdone-m1"), 250)']}],
          ['m2', 'computer_exec', {command: process.execPath, args: ['-e', '// second\nconst second_leak = 2\nconsole.log("done-m2")']}],
        ])
      } else {
        response = stop('Multiline commands completed cleanly.')
      }
    } else if (prompt === 'Parallel tools') {
      if (activeToolMessages.length === 0) {
        response = toolCalls([
          ['p1', 'computer_exec', {command: process.execPath, args: ['-e', '/* long-command-label-that-exceeds-eighty-columns-without-wrapping-timer */ console.log("live-progress-line"); setTimeout(() => console.log("alpha-ok"), 900)']}],
          ['p2', 'computer_exec', {command: process.execPath, args: ['-e', 'setTimeout(() => console.log("beta-ok"), 700)']}],
        ])
      } else {
        response = stop('Both parallel commands finished.')
      }
    } else if (prompt === 'Long output') {
      response = stop([
        '# Heading One',
        '',
        '## Heading Two',
        '',
        '### Heading Three',
        '',
        'Paragraph with `inline_code`, **bold**, *italic* and [Berry](https://berry.dev).',
        '',
        '> Quoted insight',
        '',
        '| File | Status |',
        '| --- | --- |',
        '| math.mjs | ok |',
        '',
        '```js',
        'const x = 42',
        '```',
        '',
        ...Array.from({length: 22}, (_, i) => `- Line ${i + 1}: verified output row`),
      ].join('\n'))
    } else if (prompt === 'Big command') {
      if (activeToolMessages.length === 0) {
        response = toolCall('b1', 'computer_exec', {command: process.execPath,
          args: ['-e', 'for (let i = 1; i <= 21; i++) console.log("cmd-line-" + i)']})
      } else {
        response = stop('Big command finished.')
      }
    } else if (prompt.includes('Fix math.mjs')) {
      if (activeToolMessages.length === 0) {
        response = toolCall('c1', 'files_read_text', {path: 'math.mjs'})
      } else if (activeToolMessages.length === 1) {
        const read = JSON.parse(activeToolMessages[0].content).value
        response = toolCall('c2', 'files_edit', {path: 'math.mjs', version: read.version,
          edits: [{oldText: 'return a + b + 1', newText: 'return a + b'}]})
      } else if (activeToolMessages.length === 2) {
        response = toolCall('c3', 'computer_exec', {command: process.execPath, args: ['test.mjs']})
      } else if (activeToolMessages.length === 3) {
        response = toolCall('c4', 'review', {goal: 'Fix add(a, b) in math.mjs', paths: ['math.mjs'], changes: 'Fixed off-by-one +1 in add()'})
      } else {
        const exec = JSON.parse(activeToolMessages[2].content).value
        const review = JSON.parse(activeToolMessages[3].content).value
        response = stop('Fixed `math.mjs`. Tests: **' + exec.stdout.trim() + '**. Review: ' + review)
      }
    } else {
      const earlier = []
      const currentChain = []
      for (const m of userMessages) {
        try {
          const parsed = JSON.parse(m.content)
          if (Array.isArray(parsed?.exchanges)) {
            for (const ex of parsed.exchanges) {
              for (const u of ex.userInput ?? []) if (Array.isArray(u?.messages)) earlier.push(u.messages.join(' '))
            }
          } else if (Array.isArray(parsed?.messages)) currentChain.push(parsed.messages.join(' '))
          else if (Array.isArray(parsed?.userInput)) {
            for (const u of parsed.userInput) if (Array.isArray(u?.messages)) currentChain.push(u.messages.join(' '))
          }
        } catch {}
      }
      const priorPrompts = [...earlier, ...currentChain]
      if (priorPrompts.at(-1) === prompt) priorPrompts.pop()
      response = stop('Follow-up (' + prompt + ') after: ' + priorPrompts.join(' | '))
    }
  }

  const choice = {index: 0, delta: response.delta, finish_reason: response.finish}
  const usage = {prompt_tokens: 1200, completion_tokens: 150, total_tokens: 1350, prompt_tokens_details: {cached_tokens: 600}}
  const sse = 'data: ' + JSON.stringify({id: 'clodex-reply', model, choices: [choice]}) + '\n\n'
    + 'data: ' + JSON.stringify({id: 'clodex-reply', model, choices: [], usage}) + '\n\n'
    + 'data: [DONE]\n\n'
  return new Response(sse, {headers: {'content-type': 'text/event-stream'}})
}

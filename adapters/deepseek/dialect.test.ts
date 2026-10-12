import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deepseekDialect } from './dialect.ts'

test('DeepSeek text projection is append-only, keeps ordinary prose and refuses leaked DSML markup at any cut', () => {
  const kept = ['Ready.', '  ordinary text', 'A `parameter` is named in prose', 'The word invoke appears here', '"<think>quoted</think>"', 'Spaces  ', 'Line one.\nLine two ends with a parameter.',
    'A sentence ending in the word invoke\n', 'Set the parameter name later.',
    'A long first paragraph of ordinary prose that keeps going well past the point where the decoder decides that no markup opens it, and then continues.\nSecond line.',
    'After an introduction of more than eighty characters that makes this opening line ordinary prose, the attribute string="true"> is quoted.']
  for (const source of kept) {
    for (let cut = 0; cut <= source.length; cut++) {
      const text = deepseekDialect.text()
      let shown = text.write(source.slice(0, cut))
      assert.ok(source.startsWith(shown))
      shown += text.write(source.slice(cut))
      shown += text.finish()
      assert.equal(shown, source)
      assert.equal(text.value, source)
      assert.equal(text.error, undefined)
    }
  }
  // Leading markup is held back entirely; the token inside prose still marks the
  // response invalid, though the prose before it was already streamed.
  const refused = ['｜DSML｜ parameter name="id" string="true">slide-studio', 'parameter name="action" string="true">new', '="id" string="true">invoice_intake',
    '<｜DSML｜tool_calls>\n<｜DSML｜invoke name="x">', '</｜DSML｜parameter>', "invoke name=\"machine.service.start\">", 'Some prose then <｜DSML｜tool_calls>',
    'Both journeys passed. Now I install the agent and read the shared booking record before clearing my test bookings.\n\n="id" string="true">invoice_intake',
    'The probe chain, editing, undo/redo, reload, export and its strict parse all pass. Now the delivery: install the agent and start the one application service.\n\n paramet',
    'Export runs standalone and returns valid slide JSON.\n\nparameter name="id" string="true">aurora-deck\n', "Prose first.\ninvoke name=\"machine.package.select\">"]
  for (const source of refused) {
    for (let cut = 0; cut <= source.length; cut++) {
      const text = deepseekDialect.text()
      const shown = text.write(source.slice(0, cut)) + text.write(source.slice(cut)) + text.finish()
      assert.equal(text.error, 'Model returned native tool markup as text instead of a tool call', source)
      if (!source.includes('\n') && !source.startsWith('Some prose')) assert.equal(shown, '', `Leading markup never reaches the user: ${JSON.stringify(shown)}`)
      else assert.ok(!shown.includes('tool_calls') && !shown.includes('string="true">'), JSON.stringify(shown))
    }
  }
})

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {prepareNativeHarness} from '../evals/runner.ts'

test('native evaluation refuses ambient provider expansion and ambiguous account requests before filesystem access', async () => {
  for (const modelProviders of [['openrouter', 'openrouter'], ['resend'], [['openrouter']], {openrouter: true}])
    await assert.rejects(prepareNativeHarness({modelProviders}), /Select distinct native-trial model providers/)
  for (const harnesses of [[], [{profile: 'codex'}, {profile: 'codex'}], [{profile: 'codex'}, {profile: 'claude'}, {profile: 'gemini'}], [null]])
    await assert.rejects(prepareNativeHarness({harnesses}), /Select one or two distinct native accounts/)
  await assert.rejects(prepareNativeHarness({profile: 'codex', nativeHome: '/another-account', executable: '/bin/false'}), /current account/)
  await assert.rejects(prepareNativeHarness({profile: ['codex'], executable: '/bin/false'}), /current account/)
})

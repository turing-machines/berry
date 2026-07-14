import test from 'node:test';
import assert from 'node:assert/strict';

// The OpenRouter wire translation — toOpenAI, exported pure (the
// anthropic toMessages precedent: the bend worth pinning). Media blocks
// arrive from rehydrate typed by KIND; this seam translates each to the
// dialect's own part — image_url, video_url, input_audio, file — so a
// video the operator uploaded reaches a video-capable model as a video,
// never as a silently dropped block (a loop that translates images
// alone would swallow everything else without a word).
process.env.MODEL = 'stub';

const { toOpenAI, fromOpenAI } = await import('../adapters/model/index.ts');

const b64 = 'AAAA';
const source = (media_type: string) => ({ type: 'base64', media_type, data: b64 });

test('toOpenAI: every media kind translates to its dialect part — image_url, video_url, input_audio, file', () => {
    const m = [
        {
            role: 'user',
            content: [
                { type: 'text', text: 'look at these' },
                { type: 'image', source: source('image/png') },
                { type: 'video', source: source('video/mp4') },
                { type: 'audio', source: source('audio/wav') },
                { type: 'audio', source: source('audio/mpeg') },
                { type: 'document', source: source('application/pdf') },
            ],
        },
    ];
    const [message] = toOpenAI(m, []);
    assert.equal(message.role, 'user');
    assert.deepEqual(message.content, [
        { type: 'text', text: 'look at these' },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } },
        { type: 'video_url', video_url: { url: `data:video/mp4;base64,${b64}` } },
        { type: 'input_audio', input_audio: { data: b64, format: 'wav' } },
        { type: 'input_audio', input_audio: { data: b64, format: 'mp3' } },
        { type: 'file', file: { filename: 'document.pdf', file_data: `data:application/pdf;base64,${b64}` } },
    ]);
});

test('toOpenAI: a text-only line stays a plain string; tool results ride as role tool', () => {
    const m = [
        { role: 'user', content: [{ type: 'text', text: 'just words' }] },
        {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 't1', content: 'the answer' }],
        },
    ];
    const messages = toOpenAI(m, [{ text: 'be brief' }]);
    assert.deepEqual(messages[0], { role: 'system', content: 'be brief' });
    assert.deepEqual(messages[1], { role: 'user', content: 'just words' });
    assert.deepEqual(messages[2], { role: 'tool', tool_call_id: 't1', content: 'the answer' });
});

test('toOpenAI: an assistant turn keeps its calls — id, name, JSON arguments', () => {
    const m = [
        {
            role: 'assistant',
            content: [
                { type: 'text', text: 'checking' },
                { type: 'tool_use', id: 'c1', name: 'lookup', input: { name: 'fish' } },
            ],
        },
    ];
    const [message] = toOpenAI(m, []);
    assert.equal(message.role, 'assistant');
    assert.equal(message.content, 'checking');
    assert.deepEqual(message.tool_calls, [{ id: 'c1', type: 'function', function: { name: 'lookup', arguments: '{"name":"fish"}' } }]);
});

test('fromOpenAI: whole calls parse, the finish vocabulary maps', () => {
    const whole = fromOpenAI('a word', [{ id: 'c1', name: 'record', args: '{"name":"x","body":"hi"}' }], 'tool_calls');
    assert.deepEqual(whole.content, [
        { type: 'text', text: 'a word' },
        { type: 'tool_use', id: 'c1', name: 'record', input: { name: 'x', body: 'hi' } },
    ]);
    assert.equal(whole.stop_reason, 'tool_use');
    assert.equal(fromOpenAI('done', [], 'stop').stop_reason, 'end_turn');
    assert.equal(fromOpenAI('cut', [], 'length').stop_reason, 'max_tokens');
});

test('fromOpenAI, the torn rule: unparseable NON-EMPTY arguments are a cut call whatever the finish claims', () => {
    // the wild's own signature: a provider truncates a long body
    // mid-arguments and still reports a clean 'tool_calls' — the bytes
    // win over the finish word, so the stop says max_tokens and the
    // dispatch's cut protocol answers (the budget blamed, never the
    // arguments — 18 blind retries become one honest answer)
    const torn = fromOpenAI('', [{ id: 'c1', name: 'record', args: '{"name":"x","body":"unfini' }], 'tool_calls');
    assert.equal(torn.stop_reason, 'max_tokens');
    assert.deepEqual(torn.content, [{ type: 'tool_use', id: 'c1', name: 'record', input: {} }]);
});

test('fromOpenAI: EMPTY arguments are this dialect\'s no-argument call — never the cut lane', () => {
    const bare = fromOpenAI('', [{ id: 'c1', name: 'compact', args: '' }], 'tool_calls');
    assert.equal(bare.stop_reason, 'tool_use');
    assert.deepEqual(bare.content, [{ type: 'tool_use', id: 'c1', name: 'compact', input: {} }]);
});

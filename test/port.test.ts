import test from 'node:test';
import assert from 'node:assert/strict';
import { Port } from '../core/port/index.ts';

test('RX: put queues, take drains, count tracks', () => {
    const port = new Port();
    assert.equal(port.count, 0);
    port.put('a');
    port.put('b');
    assert.equal(port.count, 2);
    assert.deepEqual(port.take(), ['a', 'b']);
    assert.equal(port.count, 0);
    assert.deepEqual(port.take(), []);
});

test('a closed world stays closed: put is refused after close', () => {
    const port = new Port();
    port.close();
    assert.equal(port.closed, true);
    assert.equal(port.put('late'), false);
    assert.equal(port.count, 0);
});

test('arrival resolves when mail arrives', async () => {
    const port = new Port();
    let woke = false;
    const parked = port.arrival().then(() => {
        woke = true;
    });
    assert.equal(woke, false);
    port.put('wake up');
    await parked;
    assert.equal(woke, true);
});

test('arrival is immediate when mail already waits or the world is closed', async () => {
    const withMail = new Port();
    withMail.put('x');
    await withMail.arrival(); // must not hang

    const closed = new Port();
    closed.close();
    await closed.arrival(); // must not hang
});

test('TX: emit forwards to the sink', () => {
    const out: any[] = [];
    const port = new Port(text => out.push(text));
    port.emit('tok');
    assert.deepEqual(out, ['tok']);
});

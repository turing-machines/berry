import { Messages } from '../core/messages/index.ts';
import { burst } from '../machine/index.ts';
import { model } from '../adapters/model/index.ts';

// The whole base, end to end: seed M with the input message, run one
// burst, print M. Message in, message grown, M is the
// trace.
const input = process.argv.slice(2).join(' ');
if (!input) {
    console.error('usage: node index.ts <input message>');
    process.exit(1);
}

const m = new Messages();
m.append('user', input);

process.stdout.write(input);
await burst(model, m, (token: any) => process.stdout.write(token));
process.stdout.write('\n');

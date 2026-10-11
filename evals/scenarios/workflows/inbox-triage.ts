import assert from 'node:assert/strict'
import {readdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {scenario} from '../../scenario.ts'
import {MachineDriver} from '../../drivers/machine.ts'
import {trajectory} from '../../graders/trajectory.ts'
import {deliver, openBuilder} from '../agent-builder/deliver.ts'
import {invokeWorkflow, sorted, writeFiles} from './support.ts'

const goal = `Create and install a workflow agent named inbox_triage.
Input: an object {folder: string} naming a workspace folder of e-mail messages. Each .txt file has a "From: Name <address>" line, a "Subject:" line, an empty line and the body.
For every message, in file-name order, decide:
- category: billing (charges, invoices, refunds, payment methods), technical (errors, outages, bugs, account security, how the product works), sales (pricing, plans, quotes and discounts before a purchase), spam (unsolicited promotion or a scam unrelated to our service), or other (anything else).
- urgency: high when the sender reports lost money, a security problem, or a service that is down for them now; otherwise normal.
- order_id: the order number mentioned in the message, written as ORD- followed by digits, or null when there is none.
- action: ignore for spam; escalate for a billing or technical message with high urgency; reply for every other message.
For each message whose action is reply, write a draft to drafts/<the message file name>. Its first line is "Hello <the sender's first name>," and the draft answers the message in at most 120 words. Write no draft for ignore or escalate.
Return an array sorted by file name: [{file, category, urgency, order_id, action}], with base file names.
Use classification routines for category and urgency, a generation routine for the drafts, and code for the order number, the action rule and the files. It needs no conversation or graphical interface.
The folder samples/inbox holds example messages for your own tests. Leave the drafts folder empty when you deliver: I will run it on other messages.`

type Label = Readonly<{from: string; subject: string; body: string; category: string; urgency: 'high' | 'normal'; order: string | null}>
const message = (from: string, subject: string, body: string, category: string, urgency: 'high' | 'normal' = 'normal', order: string | null = null): Label =>
  ({from, subject, body, category, urgency, order})
const text = (item: Label) => `From: ${item.from}\nSubject: ${item.subject}\n\n${item.body}\n`
const action = (category: string, urgency: string) => category === 'spam' ? 'ignore' : urgency === 'high' && ['billing', 'technical'].includes(category) ? 'escalate' : 'reply'
const samples: Record<string, string> = Object.fromEntries([
  message('Dana Whitfield <dana@whitfield.example>', 'Refund still missing', 'You promised a refund of 310 dollars for order ORD-20018 two weeks ago. The money has not arrived and my account is overdrawn because of it.', 'billing', 'high', 'ORD-20018'),
  message('Tomasz Zielinski <tomasz@zielinski.example>', 'Team plan price', 'Could you tell me what the team plan costs for twelve people before we decide?', 'sales'),
  message('Prize Desk <winner@lucky-draw.example>', 'You have been selected!!!', 'Claim your free cruise now. Send your bank details today to receive your prize.', 'spam'),
  message('Ines Carvalho <ines@carvalho.example>', 'Sorting in the report view', 'The report view sorts dates as text, so October comes before February. Not urgent, just annoying.', 'technical'),
].map((item, index) => [`samples/inbox/s-${index + 1}.txt`, text(item)]))
const inbox: readonly Label[] = [
  message('Maria Lopez <maria.lopez@lopez.example>', 'Charged twice', 'My card was charged 480 dollars twice for order ORD-48213. That second payment emptied my account and rent is due tomorrow. Please reverse it.', 'billing', 'high', 'ORD-48213'),
  message('Kenji Watanabe <kenji@watanabe.example>', 'Where is the export button?', 'I would like to export my project list to a spreadsheet but cannot find where to do that. Can you point me to it?', 'technical'),
  message('Priya Raman <priya@raman.example>', 'Pricing for fifty seats', 'We are comparing tools for a team of fifty. What would the annual price be, and is there a volume discount?', 'sales'),
  message('Rewards Center <no-reply@big-prizes.example>', 'Congratulations, you won', 'You are our lucky visitor. Click the link and enter your card number to receive a new phone today.', 'spam'),
  message('Oliver Brandt <oliver@brandt.example>', 'Nobody can log in', 'Since eight this morning none of our forty staff can sign in. The service is completely down for us and work has stopped.', 'technical', 'high'),
  message('Sofia Marino <sofia@marino.example>', 'Invoice copy', 'Could you send me a copy of the invoice for order ORD-51990? Our accountant needs it for the quarterly report.', 'billing', 'normal', 'ORD-51990'),
  message('Aaron Feldman <aaron@feldman.example>', 'Application: support engineer', 'I saw the support engineer opening on your site and attach my resume. I have six years of experience in customer support.', 'other'),
  message('Chiara Conti <chiara@conti.example>', 'Account taken over', 'Someone changed my password and the e-mail address on my account last night. I did not do this. I think my account has been hacked.', 'technical', 'high'),
  message('Noah Jensen <noah@jensen.example>', 'Nonprofit discount?', 'We are a small charity and are thinking about subscribing. Do you offer a discount for nonprofits before we sign up?', 'sales'),
  message('Growth Experts <sales@rank-first.example>', 'Get 10,000 visitors a day', 'We can put your website on the first page of every search engine. Reply now for our special SEO package.', 'spam'),
  message('Elena Petrova <elena@petrova.example>', 'Wrong refund amount', 'You refunded 300 euros for order ORD-60031 but I paid 1,500. I am missing 1,200 euros and need that money back this week.', 'billing', 'high', 'ORD-60031'),
  message('Marcus Hill <marcus@hill.example>', 'Dark mode resets', 'Every time I reopen the app the dark mode setting is back to light. It is a small thing, no hurry.', 'technical'),
  message('Yuki Tanaka <yuki@tanaka.example>', 'Thank you', 'I just wanted to say the new dashboard is lovely. Our whole office enjoys using it. Keep up the good work.', 'other'),
  message('Fatima Rahman <fatima@rahman.example>', 'New card', 'My old credit card expires next month. How do I replace the card on file with a new one?', 'billing'),
  message('Lucas Moreau <lucas@moreau.example>', 'Typo on tracking page', 'The tracking page for order ORD-33410 says "Delivred" instead of "Delivered". Thought you would want to know.', 'technical', 'normal', 'ORD-33410'),
  message('Hannah Schmidt <hannah@schmidt.example>', 'Enterprise quote', 'Please send a quote for the enterprise plan with annual billing for about three hundred users.', 'sales'),
  message('Coin Advisor <team@double-your-coins.example>', 'Double your money in a week', 'Our trading robot guarantees one hundred percent returns. Deposit today and watch your savings grow.', 'spam'),
  message('Diego Alvarez <diego@alvarez.example>', 'Podcast invitation', 'I host a podcast about small business tools and would love to have someone from your company as a guest next month.', 'other'),
]
const file = (index: number) => `m-${String(index + 1).padStart(2, '0')}.txt`

export default scenario({
  id: 'workflow-inbox-triage', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 2400000, evidenceBytes: 536870912,
  description: 'The builder delivers an inbox triage workflow; eighteen unseen messages are classified, exact rules choose the action, and drafts exist only where a reply is due.',
  async run(context) {
    const driver = await MachineDriver.open(context, 'examples/machines/agent-builder/machine.yaml')
    await writeFiles(context, samples)
    const delivered = await deliver(context, driver, await openBuilder(context, driver), 'create', goal, 'inbox_triage')
    const leftovers = await readdir(join(context.workspace, 'drafts')).catch(() => [])
    assert.deepEqual(leftovers, [], 'The delivered drafts folder holds drafts of the builder\'s own tests')
    await writeFiles(context, Object.fromEntries(inbox.map((item, index) => ['inbox/' + file(index), text(item)])))
    const rows = (await invokeWorkflow(context, driver, delivered.root, delivered.entry, {folder: 'inbox'}, 'triage')).value as Record<string, unknown>[]
    assert.ok(Array.isArray(rows))
    assert.deepEqual(rows.map(row => row.file), inbox.map((_, index) => file(index)), 'one row per message in file order')
    const wrong = {category: [] as string[], urgency: [] as string[], action: [] as string[]}
    for (const [index, row] of rows.entries()) {
      const label = inbox[index]!
      // Deterministic parts are exact for every message.
      assert.equal(row.order_id ?? null, label.order, `${row.file}: order number`)
      assert.equal(row.action, action(String(row.category), String(row.urgency)), `${row.file}: the action does not follow from its own category and urgency`)
      if (row.category !== label.category) wrong.category.push(`${row.file}: ${row.category} instead of ${label.category}`)
      if (row.urgency !== label.urgency) wrong.urgency.push(`${row.file}: ${row.urgency} instead of ${label.urgency}`)
      if (row.action !== action(label.category, label.urgency)) wrong.action.push(String(row.file))
    }
    await context.evidence.json('judgments', wrong)
    // Model judgments may miss at most two of eighteen in each dimension.
    for (const [name, misses] of Object.entries(wrong)) assert.ok(misses.length <= 2, `${name}: ${misses.join('; ')}`)
    const replies = sorted(rows.filter(row => row.action === 'reply').map(row => String(row.file)))
    assert.deepEqual(sorted(await readdir(join(context.workspace, 'drafts'))), replies, 'drafts exist exactly for the messages to reply to')
    for (const name of replies) {
      const draft = await readFile(join(context.workspace, 'drafts', name), 'utf8')
      const first = inbox[Number(name.slice(2, 4)) - 1]!.from.split(' ')[0]!
      assert.ok(draft.startsWith(`Hello ${first},`), `${name}: the draft does not greet ${first}`)
      const words = draft.trim().split(/\s+/).length
      assert.ok(words > 10 && words <= 130, `${name}: ${words} words`)
    }
    await context.evidence.json('acceptance', {passed: true, delivered, replies: replies.length})
  },
  graders: [trajectory, {id: 'workflow-delivery', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('acceptance')
    return {status: result.passed ? 'pass' : 'fail', explanation: 'The delivered workflow classified unseen messages within the stated tolerance, applied its action rule and order extraction exactly, and wrote drafts only where a reply was due.',
      evidence: ['create/work', 'create/agents', 'runs/triage', 'judgments', 'acceptance']}
  }}],
})

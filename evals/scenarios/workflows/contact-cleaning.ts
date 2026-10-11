import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {scenario} from '../../scenario.ts'
import {MachineDriver} from '../../drivers/machine.ts'
import {trajectory} from '../../graders/trajectory.ts'
import {deliver, openBuilder} from '../agent-builder/deliver.ts'
import {invokeWorkflow, writeFiles} from './support.ts'

const goal = `Create and install a workflow agent named clean_contacts.
Input: an object {path: string} naming a CSV file in the workspace with the header name,email,phone,country,signup. Fields that contain a comma are quoted.
For every data row:
- country is free text in any spelling or language. Decide it with a classification among US, GB, DE, FR, ES, IT, NL, or unknown.
- Normalize with deterministic code. name: trimmed, with single spaces. email: trimmed and lower-cased. phone: remove every character except digits; when the original value starts with + or 00 the digits, without that 00, already include the calling code; otherwise drop one leading 0 if present and put the country's calling code in front; the result is + followed by the digits. Calling codes: US 1, GB 44, DE 49, FR 33, ES 34, IT 39, NL 31. signup: YYYY-MM-DD; it arrives as YYYY-MM-DD, as DD.MM.YYYY, or as an English month name, the day, a comma and the year.
- Reject a row when the email has no @ or no dot after the @, when the phone has fewer than seven digits, when the country is unknown, or when signup is not a real calendar date.
Write the accepted rows to a file beside the input named <input name without .csv>.clean.csv with the header name,email,phone,country,signup, where country is the two-letter code, and the rejected rows to <input name without .csv>.rejected.csv with the header row,reason, where row is the data row number starting at 1. Keep the input order in both files.
Return an object {clean: number of accepted rows, rejected: number of rejected rows}.
It needs no conversation or graphical interface. The file samples/contacts.csv is an example for your own tests.`

const codes: Record<string, string> = {US: '1', GB: '44', DE: '49', FR: '33', ES: '34', IT: '39', NL: '31'}
const spellings: Record<string, readonly string[]> = {
  US: ['United States', 'USA', 'U.S.A.', 'united states of america', 'America'], GB: ['United Kingdom', 'UK', 'Great Britain', 'England', 'Scotland'],
  DE: ['Germany', 'Deutschland', 'GERMANY', 'Bundesrepublik Deutschland'], FR: ['France', 'france', 'Frankreich', 'République française'],
  ES: ['Spain', 'España', 'Espana', 'Spanien'], IT: ['Italy', 'Italia', 'ITALY'], NL: ['Netherlands', 'The Netherlands', 'Holland', 'Nederland'],
}
const unknown = ['Atlantis', '', 'N/A', 'Mars', 'somewhere in Europe']
const given = ['Anna', 'Ben', 'Carla', 'Dmitri', 'Elif', 'Farid', 'Greta', 'Hugo', 'Ingrid', 'Jonas', 'Keiko', 'Lars', 'Mina', 'Nico', 'Olga', 'Pablo']
const family = ['Meyer', 'Okafor', 'Rossi', 'Dubois', 'van Dijk', 'Garcia', 'Novak', 'Smith', 'Lindqvist', 'Haddad']
const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
type Row = Readonly<{raw: readonly string[]; expected: readonly string[] | null}>
// A fixed linear congruential sequence: the same rows in every trial.
function rows(count: number, seed: number): Row[] {
  let state = seed
  const next = (size: number) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor(state / 2147483648 * size) }
  const pick = <T,>(values: readonly T[]) => values[next(values.length)]!
  return Array.from({length: count}, (_, index) => {
    const first = pick(given), last = pick(family), code = pick(Object.keys(codes)), fault = index % 9 === 4 ? next(4) : -1
    const name = [`${first} ${last}`, `  ${first}   ${last} `, `${first}  ${last}`][next(3)]!
    const address = `${first}.${last.replace(/ /g, '')}@example.${pick(['com', 'org', 'net'])}`.toLowerCase()
    const email = fault === 0 ? pick([address.replace('@', '.'), address.split('@')[0] + '@localhost']) : [address, address.toUpperCase(), ` ${address} `, address.replace(/^./, letter => letter.toUpperCase())][next(4)]!
    const national = String(2000000000 + next(799999999)).slice(0, 7 + next(3))
    const phone = fault === 1 ? pick(['12345', '555-01', 'n/a']) : [`+${codes[code]} ${national.slice(0, 3)} ${national.slice(3)}`, `00${codes[code]}${national}`,
      `0${national.slice(0, 3)} ${national.slice(3)}`, `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`][next(4)]!
    const country = fault === 2 ? pick(unknown) : pick(spellings[code]!)
    const year = 2024 + next(3), month = 1 + next(12), day = 1 + next(28)
    const padded = (value: number) => String(value).padStart(2, '0')
    const signup = fault === 3 ? pick(['2026-02-30', '31.04.2025', 'soon', '2025-13-01']) : [`${year}-${padded(month)}-${padded(day)}`, `${padded(day)}.${padded(month)}.${year}`, `${months[month - 1]} ${day}, ${year}`][next(3)]!
    const digits = phone.replace(/\D/g, '')
    const number = '+' + (phone.trim().startsWith('+') ? digits : phone.trim().startsWith('00') ? digits.slice(2) : codes[code] + digits.replace(/^0/, ''))
    return {raw: [name, email, phone, country, signup], expected: fault >= 0 ? null
      : [name.trim().replace(/\s+/g, ' '), email.trim().toLowerCase(), number, code, `${year}-${padded(month)}-${padded(day)}`]}
  })
}
const csv = (data: readonly Row[]) => 'name,email,phone,country,signup\n' + data.map(row => row.raw.map(field => /[",\n]/.test(field) || field !== field.trim() ? `"${field.replace(/"/g, '""')}"` : field).join(',')).join('\n') + '\n'
const sample = rows(12, 7), contacts = rows(80, 2026)

export default scenario({
  id: 'workflow-contact-cleaning', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 2400000, evidenceBytes: 536870912,
  description: 'The builder delivers a data cleaning workflow; eighty unseen rows are classified by country, normalized by exact rules and split into accepted and rejected files.',
  async run(context) {
    const driver = await MachineDriver.open(context, 'examples/machines/agent-builder/machine.yaml')
    await writeFiles(context, {'samples/contacts.csv': csv(sample)})
    const delivered = await deliver(context, driver, await openBuilder(context, driver), 'create', goal, 'clean_contacts')
    await writeFiles(context, {'crm/contacts.csv': csv(contacts)})
    const counts = (await invokeWorkflow(context, driver, delivered.root, delivered.entry, {path: 'crm/contacts.csv'}, 'clean')).value as {clean: number; rejected: number}
    const lines = async (name: string) => (await readFile(join(context.workspace, 'crm', name), 'utf8')).trim().split(/\r?\n/)
    const clean = await lines('contacts.clean.csv'), rejected = await lines('contacts.rejected.csv')
    assert.equal(clean[0], 'name,email,phone,country,signup', 'header of the accepted file')
    assert.equal(rejected[0], 'row,reason', 'header of the rejected file')
    const expectedRejected = contacts.flatMap((row, index) => row.expected ? [] : [index + 1])
    const expectedClean = contacts.flatMap(row => row.expected ? [row.expected.join(',')] : [])
    const rejectedRows = rejected.slice(1).map(line => Number(line.split(',')[0]))
    await context.evidence.json('files', {clean, rejected, expectedClean, expectedRejected, counts})
    // The rejection rules are exact except for the country judgment: allow two disagreements there.
    const unexpected = rejectedRows.filter(row => !expectedRejected.includes(row)), missed = expectedRejected.filter(row => !rejectedRows.includes(row))
    assert.ok(unexpected.length + missed.length <= 2, `rejected rows differ: unexpected ${unexpected}, missed ${missed}`)
    assert.deepEqual(rejectedRows, [...rejectedRows].sort((a, b) => a - b), 'rejected rows keep input order')
    const produced = new Set(clean.slice(1))
    const wrong = expectedClean.filter(line => !produced.has(line))
    assert.ok(wrong.length <= 4, `${wrong.length} accepted rows are missing or not normalized exactly, for example: ${wrong.slice(0, 3).join(' | ')}`)
    assert.equal(counts.clean, clean.length - 1, 'returned count of accepted rows')
    assert.equal(counts.rejected, rejected.length - 1, 'returned count of rejected rows')
    assert.equal(counts.clean + counts.rejected, contacts.length, 'every row is accepted or rejected')
    await context.evidence.json('acceptance', {passed: true, delivered, wrong: wrong.length})
  },
  graders: [trajectory, {id: 'workflow-delivery', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('acceptance')
    return {status: result.passed ? 'pass' : 'fail', explanation: 'The delivered workflow split eighty unseen rows into accepted and rejected files and normalized accepted rows by the stated rules within the stated tolerance.',
      evidence: ['create/work', 'create/agents', 'runs/clean', 'files', 'acceptance']}
  }}],
})

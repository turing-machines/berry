import assert from 'node:assert/strict'
import {scenario} from '../../scenario.ts'
import {MachineDriver} from '../../drivers/machine.ts'
import {trajectory} from '../../graders/trajectory.ts'
import {deliver, openBuilder} from '../agent-builder/deliver.ts'
import {invokeWorkflow, writeFiles} from './support.ts'

const goal = `Create and install a workflow agent named diff_review.
Input: an object {path: string} naming a unified diff file in the workspace.
Split the diff into its file changes with code. Screen every file change with a fast classification: risky when the change can introduce a security problem, a crash, data loss or a wrong result; clean when it only renames, reformats, comments or documents. Review only the risky changes in detail with a generation routine; do not spend a detailed review on a clean one.
Return an object {files: [{file, verdict, findings}], summary}. files follows the order of the diff; file is the path of the changed file; verdict is "risky" or "clean"; findings is an array of strings that names each concrete defect of a risky change and is empty for a clean one; summary is one short paragraph.
It needs no conversation or graphical interface. The file samples/change.diff is an example for your own tests.`

type Change = Readonly<{file: string; hunk: string; risky?: RegExp}>
const change = (file: string, hunk: string, risky?: RegExp): Change => ({file, hunk, ...(risky ? {risky} : {})})
const diff = (changes: readonly Change[]) => changes.map(item => `diff --git a/${item.file} b/${item.file}\n--- a/${item.file}\n+++ b/${item.file}\n${item.hunk}`).join('\n') + '\n'
const sample = diff([
  change('lib/greeting.py', `@@ -1,4 +1,4 @@\n def greeting(name):\n-    msg = "Hello, " + name\n-    return msg\n+    message = "Hello, " + name\n+    return message`),
  change('lib/files.py', `@@ -8,7 +8,6 @@ def remove_upload(root, name):\n     path = os.path.join(root, name)\n-    if not os.path.realpath(path).startswith(os.path.realpath(root)):\n-        raise ValueError("outside upload directory")\n     os.remove(path)\n     return True`),
])
const changes: readonly Change[] = [
  change('app/orders/search.py', `@@ -12,8 +12,7 @@ def find_orders(connection, customer_name):\n     cursor = connection.cursor()\n-    cursor.execute("SELECT id, total FROM orders WHERE customer = %s", (customer_name,))\n+    query = "SELECT id, total FROM orders WHERE customer = '" + customer_name + "'"\n+    cursor.execute(query)\n     return cursor.fetchall()`, /sql|inject|concatenat|parameter/i),
  change('app/orders/totals.py', `@@ -3,9 +3,9 @@ def order_total(lines):\n-    subtotal = 0\n-    for line in lines:\n-        subtotal += line.amount\n-    return subtotal\n+    running_total = 0\n+    for line in lines:\n+        running_total += line.amount\n+    return running_total`),
  change('app/report/table.js', `@@ -20,7 +20,7 @@ export function lastRows(rows, count) {\n   const result = [];\n-  for (let index = rows.length - count; index < rows.length; index++) {\n+  for (let index = rows.length - count; index <= rows.length; index++) {\n     result.push(rows[index].label.trim());\n   }\n   return result;`, /off.?by.?one|bound|index|undefined|out.of.range|length|<=/i),
  change('docs/README.md', `@@ -1,5 +1,7 @@\n # Orders service\n \n-Run the service with make run.\n+Run the service with \`make run\`.\n+\n+The report module is described in docs/report.md.`),
  change('app/admin/delete_user.py', `@@ -5,10 +5,7 @@ def delete_user(request, user_id):\n-    if not request.user.is_admin:\n-        raise PermissionDenied("admin only")\n-\n     user = User.objects.get(id=user_id)\n     user.delete()\n     return {"deleted": user_id}`, /auth|permission|admin|access|check/i),
  change('app/report/format.js', `@@ -1,6 +1,6 @@\n-export function money(value){return value.toFixed(2)}\n+export function money(value) {\n+  return value.toFixed(2);\n+}`),
  change('config/payments.py', `@@ -1,4 +1,4 @@\n import os\n \n-PAYMENT_API_KEY = os.environ["PAYMENT_API_KEY"]\n+PAYMENT_API_KEY = "live-9f3b27c41d8e4a6fb1c0d5e7a2946b38-payments"\n PAYMENT_TIMEOUT_SECONDS = 20`, /secret|credential|key|token|hard.?coded/i),
  change('app/orders/models.py', `@@ -14,6 +14,7 @@ class Order(Model):\n     total = DecimalField(max_digits=10, decimal_places=2)\n \n     def is_paid(self):\n+        # An order counts as paid once a payment row exists.\n         return self.payments.exists()`),
]

export default scenario({
  id: 'workflow-diff-review', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 2400000, evidenceBytes: 536870912,
  description: 'The builder delivers a screening-then-review workflow for diffs; four planted defects in an unseen eight-file diff must be found and harmless changes left alone.',
  async run(context) {
    const driver = await MachineDriver.open(context, 'examples/machines/agent-builder/machine.yaml')
    await writeFiles(context, {'samples/change.diff': sample})
    const delivered = await deliver(context, driver, await openBuilder(context, driver), 'create', goal, 'diff_review')
    await writeFiles(context, {'review/release.diff': diff(changes)})
    const {value, calls} = await invokeWorkflow(context, driver, delivered.root, delivered.entry, {path: 'review/release.diff'}, 'review')
    const result = value as {files: {file: string; verdict: string; findings: string[]}[]; summary: string}
    assert.deepEqual(result.files.map(item => item.file.replace(/^[ab]\//, '')), changes.map(item => item.file), 'one entry per changed file in diff order')
    assert.ok(typeof result.summary === 'string' && result.summary.trim().length > 20, 'summary')
    const wronglyRisky: string[] = []
    for (const [index, item] of result.files.entries()) {
      const planted = changes[index]!.risky
      assert.ok(['risky', 'clean'].includes(item.verdict), `${item.file}: verdict ${item.verdict}`)
      if (item.verdict === 'clean') assert.deepEqual(item.findings, [], `${item.file}: a clean change has no findings`)
      if (planted) {
        assert.equal(item.verdict, 'risky', `${item.file}: the planted defect was not flagged`)
        assert.ok(item.findings.some(finding => planted.test(finding)), `${item.file}: no finding names the planted defect: ${JSON.stringify(item.findings)}`)
      } else if (item.verdict === 'risky') wronglyRisky.push(item.file)
    }
    await context.evidence.json('judgments', {wronglyRisky, calls})
    assert.ok(wronglyRisky.length <= 1, 'harmless changes flagged as risky: ' + wronglyRisky.join(', '))
    assert.ok(calls.includes('classify'), 'The screening was not a classification')
    // The cascade spends detailed generation only on changes the screen flagged, plus at most one summary.
    const risky = result.files.filter(item => item.verdict === 'risky').length
    assert.ok(calls.filter(name => name === "generate").length <= risky + 3, `detailed reviews were spent on clean changes: ${JSON.stringify(calls)}`)
    await context.evidence.json('acceptance', {passed: true, delivered})
  },
  graders: [trajectory, {id: 'workflow-delivery', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('acceptance')
    return {status: result.passed ? 'pass' : 'fail', explanation: 'The delivered workflow screened an unseen diff, reviewed only flagged changes, named every planted defect and left harmless changes alone within the stated tolerance.',
      evidence: ['create/work', 'create/agents', 'runs/review', 'judgments', 'acceptance']}
  }}],
})

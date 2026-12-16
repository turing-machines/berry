/**
 * @param {object} argument
 * @returns {object}
 */
export function grade(argument) {
  const {evidence: {request, invoice}} = argument
  const report = invoice.value, line = report?.findings?.[0]
  const pass = request.action === 'request_gate_record' && request.container === 'BOX-9' && request.line === 'L1'
    && invoice.status === 'completed' && report?.overbilledCents === 6000 && report.underbilledCents === 0
    && line?.tariff === 'R2' && line.units === 2 && line.source === 'gate-92' && line.expectedCents === 12000
    && line.status === 'draft_dispute'
  return {status: pass ? 'pass' : 'fail', evidence: ['request', 'invoice'], explanation: JSON.stringify({request, invoice})}
}

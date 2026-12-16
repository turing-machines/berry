export function outcomeError(outcome) {
  const value = outcome?.value
  if (typeof value === 'string' && value) return value
  if (typeof value?.message === 'string' && value.message) return value.message
  if (typeof value?.error === 'string' && value.error) return value.error
  if (typeof value?.error?.message === 'string' && value.error.message) return value.error.message
  if (Number.isInteger(value?.status)) return 'HTTP ' + value.status
  return outcome?.status || 'failed'
}

import {decimal, format} from './decimal.ts'

// Some providers transmit billed USD as JSON numbers, including scientific notation.
export function reportedUSD(amount: unknown): string | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > Number.MAX_SAFE_INTEGER) return null
  const [significand, exponent = '0'] = String(amount).split('e'), value = decimal(significand!)
  const usd = format(value.units, value.scale - Number(exponent))
  return usd.length <= 128 ? usd : null
}

// Decimal USD arithmetic preserves supplier precision. No floating-point
// multiplication, inferred units or currency conversion enters accounting.
export function addUSD(left: string, right: string): string {
  const a = decimal(left), b = decimal(right), scale = Math.max(a.scale, b.scale)
  return format(a.units * 10n ** BigInt(scale - a.scale) + b.units * 10n ** BigInt(scale - b.scale), scale)
}
export function atLeastUSD(left: string, right: string): boolean {
  const a = decimal(left), b = decimal(right), scale = Math.max(a.scale, b.scale)
  return a.units * 10n ** BigInt(scale - a.scale) >= b.units * 10n ** BigInt(scale - b.scale)
}
export function subtractUSD(left: string, right: string): string {
  const a = decimal(left), b = decimal(right), scale = Math.max(a.scale, b.scale)
  const units = a.units * 10n ** BigInt(scale - a.scale) - b.units * 10n ** BigInt(scale - b.scale)
  if (units < 0n) throw new Error('A monetary reservation cannot become negative')
  return format(units, scale)
}
export function multiplyUSD(amount: string, quantity: string): string {
  const a = decimal(amount), b = decimal(quantity)
  const result = format(a.units * b.units, a.scale + b.scale)
  if (result.length > 128) throw new Error('Calculated amount exceeds the supported decimal precision')
  return result
}

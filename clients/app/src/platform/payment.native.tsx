import type {PaymentDetails} from './contracts.ts'
import {Text} from '../ui/text.tsx'
export const supportsPayment = false
export function Payment(_props: {details: PaymentDetails; complete(): void}) {
  return <Text>Purchases are not available in this mobile build. Your existing plan and allowances remain available.</Text>
}

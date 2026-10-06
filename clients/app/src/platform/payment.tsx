import {useEffect, useRef, useState} from 'react'
export type PaymentDetails = Readonly<{origin: string; publishableKey: string; clientSecret: string}>
export const supportsPayment = true

export function Payment({details, complete}: {details: PaymentDetails; complete(): void}) {
  const frame = useRef<HTMLIFrameElement>(null), [error, setError] = useState(''), done = useRef(complete)
  done.current = complete
  const origin = new URL(details.origin).origin
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== origin || event.data?.contract !== 'berry-payment-v1') return
      if (event.data.status === 'complete') done.current()
      if (event.data.status === 'unavailable') setError('Payment is unavailable. Your original purchase is retained.')
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [origin])
  return <>{error && <p role="alert">{error}</p>}<iframe ref={frame} title="Secure payment" src={origin + '/payment'} referrerPolicy="no-referrer"
    sandbox="allow-scripts allow-same-origin allow-forms" allow="payment" style={{width: '100%', height: 680, border: 0}}
    onLoad={() => frame.current?.contentWindow?.postMessage({contract: 'berry-payment-v1', publishableKey: details.publishableKey, clientSecret: details.clientSecret}, origin)} /></>
}

'use client'

import {useRef, useState, type ReactNode} from 'react'

export function AgentSetupPrompt({children, label}: {children: ReactNode; label: string}) {
  const prompt = useRef<HTMLPreElement>(null)
  const [status, setStatus] = useState('')

  async function copy() {
    if (!prompt.current) return
    try {
      await navigator.clipboard.writeText(prompt.current.textContent)
      setStatus('Copied')
    } catch {
      setStatus('Select and copy the message above.')
    }
  }

  return <div className="not-prose my-4 rounded-xl border bg-fd-card p-4">
    <pre ref={prompt} className="wrap-anywhere whitespace-pre-wrap font-mono text-sm">{children}</pre>
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <button type="button" onClick={copy} className="cursor-pointer rounded-lg bg-fd-primary px-3 py-2 text-sm font-medium text-fd-primary-foreground">{label}</button>
      <span role="status" className="text-sm text-fd-muted-foreground">{status}</span>
    </div>
  </div>
}

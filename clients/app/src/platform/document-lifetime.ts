// A normal document exit releases disposable listeners; a cached document
// keeps its live interfaces for back/forward restoration.
export function onDocumentClose(close: () => void): () => void {
  const hide = (event: PageTransitionEvent) => {if (!event.persisted) close()}
  window.addEventListener('pagehide', hide)
  return () => window.removeEventListener('pagehide', hide)
}

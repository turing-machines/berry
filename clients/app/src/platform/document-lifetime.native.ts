// Native component unmount owns cleanup; there is no browser document exit.
export function onDocumentClose(_close: () => void): () => void {return () => {}}

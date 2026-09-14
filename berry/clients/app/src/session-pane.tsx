import { ChatPane } from "./chat-pane.tsx"
import { useMachine } from "./use-machine.ts"
import type { DockContent } from "./presentation-types.ts"

/** Select another session through the shared conversation projection. */
export function SessionPane({ server, sessid, onContent }: Readonly<{ server: string; sessid: string; onContent(content: DockContent): void }>) {
  const machine = useMachine(server, sessid)
  return <ChatPane machine={machine} readOnly session={sessid}
    onMedia={(entries, index) => onContent({ kind: "media", entries, index })}
    onScreen={address => onContent({ kind: "screen", address, server })}
    onSession={sessid => onContent({ kind: "session", sessid, server })} />
}

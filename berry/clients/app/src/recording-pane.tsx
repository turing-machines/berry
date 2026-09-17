import { ChatPane } from "./chat-pane.tsx"
import { useMachine } from "./use-machine.ts"
import type { DockContent } from "./presentation-types.ts"

/** A recording's transcript through the shared feed projection: the same pane, the same pages, read by chunks. */
export function RecordingPane({ server, id, onContent }: Readonly<{ server: string; id: string; onContent(content: DockContent): void }>) {
  const machine = useMachine(server, undefined, id)
  return <ChatPane machine={machine} readOnly session={id}
    onMedia={(entries, index) => onContent({ kind: "media", entries, index })}
    onScreen={address => onContent({ kind: "screen", address, server })}
    onSession={sessid => onContent({ kind: "session", sessid, server })} />
}

/** The kinds of session this machine runs: the conversation, a voice call, a task, a summary the machine writes, a
 * classification the machine asks. The kind is the program's, by its name in the seed; the composition's registry maps one
 * to the other, and a client lists only the first three. */
export type SessionKind = "chat" | "voice" | "task" | "summary" | "classification"

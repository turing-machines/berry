# Compose routines

For a fixed set of choices, put their values in the model routine's `outputSchema`. Route the result in code. When two independent checks can overlap, obtain both handles with `ctx.call` before waiting on either child. Pass the relevant input to each child and inspect its outcome. [Routines](/routines) · [Design patterns](/reference/patterns)

Use `interactive: true` for a conversation. A code routine can also read and write its ports directly. To survive a restart across a wait, return a continuation with the state its resume function needs. [Ports](/ports) · [Recovery](/recovery)

Use the model-free [Echo project](/reference/echo) and its [evaluation files](/evaluations) to exercise a scenario and grade the observed result.

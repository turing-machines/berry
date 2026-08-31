# pipeline

Apply this implementation when an obligation's complete input depends on an
earlier accepted result. When this Block is loaded, apply it in the current
frame. When it is selected as the system of a closed call, its argument is the
complete pipeline objective and its child head returns the last sufficient
value to the caller. This routine implements `workflow.md`; it adds no program
counter.

## Data

A pipeline is the prerequisite path `o1 -> o2 -> ... -> on`. Only the path is
ordered; independent siblings remain unordered and belong in `fanout.md`.
Each stage keeps the shared obligation record
`(name, objective, acceptedWhen, after)`.

## Expansion

1. Emit a call only for the earliest unaccepted ready stage. Its argument is
   complete from standing inputs.
2. When the return lands, validate it. Only an accepted return makes the next
   stage ready. A rejected value derives a repair obligation at that stage,
   never a restart of the whole prefix.
3. Pass a prior result by its exact visible address. If the next stage is a
   closed dependency boundary, use the current shared window and state the
   address operand in its argument; never transcribe the result:

   ```text
   call { "system": "computer.md", "base": "base", "argument": "Transform the accepted value at <exact visible address> by <complete operation>. Accepted when: <observation>. Return: <sufficient value>." }
   ```

4. A stage whose evidence reveals several independent successors changes the
   graph shape: load `fanout.md` and emit that ready frontier together. A later
   convergence composes `fanin.md`.

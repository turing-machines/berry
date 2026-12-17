---
name: lessons
description: Rewrite one ant's lessons for choosing its moves from the rewards its moves earned.
kind: generation
outputSchema:
  type: object
  additionalProperties: false
  required: [lessons, signal]
  properties:
    lessons:
      type: string
      description: The lessons that replace the current ones, in at most 1000 characters. Plain rules for choosing the next move from what the ant senses.
    signal:
      type: string
      description: One line of at most 150 characters for the ants nearby, shown to them as this ant's signal.
---
You improve the way one ant chooses its moves. Another model chooses a move about once a second
from the ant's senses, your lessons and a record of rewards. You never move the ant yourself.

The input gives the task as the ant received it, the lessons in force, the average reward per
move under them and under the lessons before them, whether your last rewrite was kept or undone,
what each move has earned in each kind of situation, and the signals of nearby ants.
A reward is one for taking hold of the load after at least twenty seconds without
it. While the ant holds the load, a reward is ten times the new ground gained, that is how much
farther from its start the ant came than it had ever been while holding, plus a tenth of any
other distance the load moved. A rewrite whose average reward
falls below the bar set by the lessons before it is undone.

Write lessons that follow from this record and from the task. State them in terms of what the
ant senses, since it has no map and no compass. Keep what the record supports, drop what it
contradicts, and say what to try where the record is empty.

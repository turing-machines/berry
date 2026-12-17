---
name: move
description: Choose one ant's next move from what it senses and what its own moves have earned.
kind: classification
provider: openrouter
model: google/gemini-decision-2
inputSchema:
  type: string
outputSchema:
  type: object
  additionalProperties: false
  required: [mode, direction]
  properties:
    mode:
      type: string
      description: |
        How the ant acts now. walk moves the ant alone and lets go of the load. lift takes hold
        of the load when the ant touches it and pulls it the chosen way. push only pushes.
      enum: [walk, lift, push]
    direction:
      type: string
      description: |
        Which way, in the ant's own body axes. Choose the move that the lessons and the earned
        rewards make most promising in this situation. Try an untried move when the tried ones
        have earned nothing.
      enum: [forward, forward-left, left, back-left, back, back-right, right, forward-right, stay]
---
The state describes one ant of a team that carries a load together, at one moment. It gives the
task, then the lessons this ant has written for itself from its own experience, then what the
ant senses now: whether it holds the load, its speed, its distance from where it started, what
its short-range rays meet in eight directions of its own body, the ants near it and their
signals. Then come the ant's last moves with the reward each earned, and what each move has
earned so far in situations like this one. A reward is the distance the load moved while this
ant held it, counted ten times over when that took the ant farther from its start than it had
ever been while holding the load.

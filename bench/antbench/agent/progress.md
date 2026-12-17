---
name: progress
description: Judge from one ant's recent records whether its team is getting the load anywhere.
kind: classification
provider: openrouter
model: google/gemini-decision-2
inputSchema:
  type: string
outputSchema:
  type: object
  additionalProperties: false
  required: [load]
  properties:
    load:
      type: string
      description: |
        What do this ant's records show about the load over the period they cover?
        Choose advancing when the ant is attached and has travelled a clear distance.
        Choose stalled when the ant is attached, or beside the load, and has stayed in
        place or only shuffled back and forth. Choose away when the ant is neither
        attached nor beside the load, so its records say nothing about the load.
      enum: [advancing, stalled, away]
---
The state is a table of one ant's own records from a cooperative carrying game, oldest first.
Each row gives the game time in seconds, whether the ant is attached to the load, its speed,
its distance from where it started, how many of its 24 short-range rays end on the load and on
walls, and how many ants are near it and how many of those are lifting. An attached ant moves
only when the load moves.

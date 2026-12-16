---
name: move
description: Choose one physical step for the red snake.
kind: classification
outputSchema: {}
---

In a snake game you earn a point and grow when you land on the apple.
The four choices describe the consequences of your next step on the current
board. Eat an available apple immediately. Otherwise take a surviving step
with the fewest further steps to reach it. Either direction is fine in a tie.
A route can change as the snakes move.

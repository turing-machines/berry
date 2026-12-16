# Classifier snake

Steer the green snake with the arrow keys or WASD. Both snakes move one cell per
turn. Eating the apple scores one point and grows the snake. Walls and bodies
are fatal. In a head-on collision the longer snake survives, and a tie ends the
match for both.

From the Berry checkout, choose a classification model with `berry runtime models classification`. A decision is requested on each turn and the provider may charge for it.

```sh
berry run examples/snake-ai --persist
```

The Node launcher (`node examples/snake-ai/snake.js`) selects the same persistent
session mode. The runtime stores input receipts on disk, so long games can
continue past the temporary session's receipt limit. R starts a new board in
the same session. The board and score belong to the open terminal.

Each turn locks in the player's direction and sends the board to the `move`
routine that chooses the next move. The board waits for its answer and executes that
direction once, including moves that cause a collision. You can queue your next
turn while the model is thinking. P pauses or resumes, R restarts, and Q quits.
If delivery is uncertain, Enter resends the same turn with its original request
ID. If the classifier reports a failure, Enter requests a fresh decision.

The observation describes immediate collisions and the distance to the apple
after each candidate step on the current board, including an immediate pickup. The classifier chooses among the four directions.

Run the apple-collection scenarios against the configured classification model.

```sh
berry run examples/snake-ai --export selftest --json
```

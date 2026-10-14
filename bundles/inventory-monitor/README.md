# Inventory monitor

This ordinary agent checks a supplied State snapshot, with no model dependency.
Direct and scheduled invocations use the same `monitor` entry and input:

```json
{"sourceKey":"inventory","checkpointKey":"inventory-checkpoint","minimum":5}
```

Supply a source value such as `{"count":12}` through the granted State namespace.
An unchanged version returns quietly; a new count below the threshold publishes
one explicit notification. State CAS prevents concurrent instances from both
claiming a snapshot. Unresolved publication stays visible as `review_required`;
inspect its original History before modifying the checkpoint.

For authored timing, add `"adaptive":true` to scheduled input and grant
`machine.schedule.next`. The agent reads its own schedule and observed clock,
then chooses one minute for low stock or one hour otherwise. It cannot change
another instance's schedule, increase the accepted budget or undo a user Pause.
An exhausted total-run or expiry bound ends this policy without rearming.
Direct calls leave `adaptive` omitted or false because they have no owned timer.

The example uses the State and notification grants plus its own timing grant.
It needs no process, persistent model loop, custom daemon type or scheduling
library. A real inventory integration can replace the supplied State snapshot
with an explicitly granted resource; the platform scheduler remains unchanged.

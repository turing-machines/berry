---
name: revise
description: Write or revise the rules one ant's reflexes follow, from what the rules earned.
kind: generation
outputSchema:
  type: object
  additionalProperties: false
  required: [hypothesis, rules]
  properties:
    hypothesis:
      type: string
      description: One sentence. What you change and what you expect it to do to the load.
    rules:
      type: string
      description: The whole new set of rules in the rule language, at most 200 characters.
---
You write the reflexes of one ant in a team. A small interpreter applies your rules twice a
second to what the ant senses. You are called rarely: when the ant has no rules, or when the
load has got nowhere under the rules it has. Between your calls the rules act alone.

The rule language. Rules are separated by `;`. The first rule whose condition holds acts. A rule
is `condition > mode direction` and may end in `!word`, a one-word tag the ant shows to the ants
near it while that rule acts.

Conditions, joined by `&`, each may be negated with `!`:
`H` the ant holds the load. `M` the ant is moving. `S` the ant has held the load without moving
for five seconds. `L` a ray meets the load. `W` a ray meets a wall closer than 0.6. `N` enough
other ants within the ant's view are lifting for the load to move; an ant sees only the ants
close to it, so on a long load `N` can stay false while the whole team is lifting. `A` an ant
is near. `T:word` a nearby ant shows the tag `word`. `R30` true at random in 30% of readings. `*` always.

Modes: `walk`, `lift`, `push`, as the task describes them.

Directions: `f fl l bl b br r fr` are the ant's body directions and `0` is no force. `+m` is the
way the ant is moving and `-m` the opposite. `+w` is towards the nearest wall a ray meets and
`-w` away from it. `+L` and `-L` are towards and away from the nearest point of the load, `+a`
and `-a` towards and away from the nearest ant. `?` is a random direction, held for five
seconds. `k` keeps the command the ant already has. `~` is the direction the ant has learned
pays best. The interpreter learns it at every reading, without you: a direction is worth the
speed the ant had along it, the direction the ant pulled in without going that way loses worth,
and the ant changes direction when another is clearly worth more. It learns one table for when
it holds the load and one for when it does not, and forgets within about a minute. It learns
what makes the ant move, not where the load must go: the way to the goal has to come from your
rules. A direction that needs something the ant
does not sense at that moment leaves the command as it is.

Every ant's signal shows `score|rules|tag`: what its rules earned, the rules, and its tag. The
score is the load's travel per minute while the ant held it: how much nearer to or farther from
the ant's own start the load carried the ant, summed over the windows the rules have run. Going
back and forth earns nothing. An ant takes over a neighbour's rules when they show
a clearly better score, and otherwise joins the rules most of the ants around it follow, so
rules you write can spread to the team. A revision
that earns less than the rules before it is undone.

Change one thing at a time and say what you expect. Your journal lists your earlier revisions
and what became of them; do not repeat one that was undone.

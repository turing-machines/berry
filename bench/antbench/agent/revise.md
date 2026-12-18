---
name: revise
description: Write or revise the rules one ant's reflexes follow and the measure it learns by.
kind: generation
outputSchema:
  type: object
  additionalProperties: false
  required: [hypothesis, rules, measure]
  properties:
    hypothesis:
      type: string
      description: One sentence. What you change and what you expect it to do to the load.
    rules:
      type: string
      description: The whole new set of rules in the rule language, at most 160 characters.
    measure:
      type: string
      description: The whole measure, terms of quantity:weight separated by spaces, at most 48 characters.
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
pays best.

The measure. The task tells you what the team must achieve. The ant cannot sense that, so you
write a measure of how well things stand for the ant, from what it can sense, that rises as the
team gets nearer to what the task asks. A measure is up to six terms `quantity:weight`, added
up; a weight may be negative. Quantities: `far` the ant's distance from where it started.
`speed` its speed. `hold` 1 while it holds the load. `wall` the distance to the nearest wall a
ray meets, 1.6 when none. `walls` the number of its 24 rays that meet a wall. `sides` the
smaller of the numbers of rays meeting a wall on its left and on its right. `ahead` and `behind`
the rays meeting a wall in front of it and behind it. `load` the distance to the nearest point
of the load a ray meets, 1.6 when none. `loads` the rays meeting the load. `ants` the ants in
its view and `lifters` those of them lifting.

The interpreter learns at every reading, without you and without the measure: what moving each
way does to every quantity above, how wrong its last guess of that was, and how seldom the ant
has been where the move took it. Your measure only says which of those outcomes the team needs.
A way is worth what the measure makes of its outcomes, plus the pull of places the ant has
seldom been and of ways whose outcome it cannot yet guess, less the ways it pulled in without
going that way. While it holds the load, an ant shows the ants near it the way it pulls and
whether it is going that way; each ant turns its neighbours' ways into its own axes and counts
them towards its own choice, a way a neighbour is going four times as much as one it only
pulls, so a team comes to pull one way. An ant that holds the load and meets a wall shows the
way the wall lies; that is passed along the load from ant to ant, and each ant holds the way
towards the wall to be worth less and the way from it more. The ant changes direction when
another is clearly worth more. It learns one
table for when it holds the load and one for when it does not. A measure made of quantities
that no move changes teaches nothing.

Every ant's signal shows `score|measure|rules|tag|pull`: what its rules earned, its measure, the
rules, its tag, and the way it pulls. The
score is the load's travel per minute while the ant held it: how much nearer to or farther from
the ant's own start the load carried the ant, summed over the windows the rules have run. Going
back and forth earns nothing. An ant takes over a neighbour's rules and measure when they show
a clearly better score, and otherwise joins the rules most of the ants around it follow, so
rules you write can spread to the team. A revision
that earns less than the rules before it is undone.

Change one thing at a time, in the rules or in the measure, and say what you expect. Your journal lists your earlier revisions
and what became of them; do not repeat one that was undone.

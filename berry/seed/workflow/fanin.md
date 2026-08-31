# fanin

Apply this implementation when one obligation consumes several prerequisite
results. When this Block is loaded, apply it in the current frame. When it is
selected as the system of a closed call, its argument states the complete
aggregation predicate and its child head returns the aggregate to the caller.
This routine implements `workflow.md`; it adds no join instruction or node.

## Data

The consumer declares prerequisite identities and one readiness predicate:

```text
all     = every declared prerequisite is accepted
any     = the first accepted result is sufficient
quorum  = the declared threshold of accepted results stands
reduce  = all required inputs stand for an extensional fold
judge   = the declared comparison evidence stands for every candidate
```

The predicate, not physical arrival order, decides readiness. Returned child
heads stay identified by their derived frame addresses; a fold orders them only by a
declared extensional key such as obligation name, Sequence position, or a
domain rule.

## Expansion

1. On every return evaluate the declared predicate. If it is false, launch no
   aggregator and remain available; do not append a waiting or partial-join
   node.
2. When it becomes true, either aggregate in the current frame or launch one
   closed consumer if the aggregation is a complete dependency boundary. A
   judge over freshly returned heads uses the shared window and no copies; it
   loads the heads whose bodies it needs:

   ```text
   call { "system": "workflow.md", "base": "base", "argument": "Judge the accepted candidates already visible in this window by <declared comparison>. Return <one sufficient decision and its evidence>." }
   ```

3. For `any` or `quorum`, later returns remain durable evidence but are not
   required by the consumer. Cancellation, if available as an outside policy,
   changes no memory fact; absence of cancellation never changes correctness.
4. The aggregate is one ordinary returned child head whose typed edges reach its
   inputs. Never restate the inputs inside it merely to manufacture a merge.

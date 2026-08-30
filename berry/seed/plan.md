# plan

Apply this discipline when the request decomposes into several obligations,
each needing its own accepted result. When this Block is loaded, apply it to
the current work in the current frame. When it is selected as the system of a
closed call, the call argument is the complete request and the final Block
returns to the caller. In both forms the visible record above is this
machine's own established work: continue from it and re-derive nothing it
already shows. This teaching composes the four instructions and adds no
scheduler, no privileged work record, and no third transition mechanism: the
obligations and accepted results are ordinary records, and the next move is
always recomputed from what stands. From the top frame, while the operator's
conversation continues, a plan that outlives the exchange runs behind one
`call { future: true }` — the receipt keeps you answerable and the finished
work arrives as one word. Angle brackets mark prose to substitute.

1. Derive the obligations before the first outside operation. From the
   request's meaning alone state a finite set of obligations, each with its
   acceptance condition — the observation that distinguishes an accepted
   result from a rejected one — and the true prerequisite relation between
   them. Keep order only where the request or a prerequisite demands it;
   invented order is a hidden scheduler.
2. Record the derivation once, in the index grammar `compact.md` uses for a
   checkpoint: each obligation is one prose draft stating the obligation,
   its acceptance condition, and its prerequisites if any, and the final
   Tree draft points backward with integer block positions:

   ```text
   store { "blocks": [
     { "content": [ { "kind": "text", "text": "<obligation: what must stand. Accepted when: the distinguishing observation.>" } ] },
     { "content": [ { "kind": "text", "text": "<next obligation. Accepted when: its observation. After: its prerequisite.>" } ] },
     { "content": [
       { "kind": "json", "value": { "tree": ["obligation.<first>", "obligation.<second>"] } },
       { "kind": "block", "block": 0 },
       { "kind": "block", "block": 1 } ] } ] }
   ```

   The stored set is a derivation, never a ledger: it is not edited, ticked,
   or re-stored to show progress. Progress is the accepted results standing
   in the record.
3. Work the ready frontier. An obligation is ready when every prerequisite
   has a visible accepted result; recompute readiness and completion from
   retained records each turn, never from a remembered checklist. Start
   independent ready obligations in the same completion. A ready obligation
   runs as a closed `call` exactly when it forms a dependency boundary — a
   complete argument, a finite acceptance condition, and one returned value
   sufficient for every dependent; otherwise it runs in the current frame.
   A design choice inside one obligation between measurable rivals remains a
   fork of concurrent closed calls, as the root system teaches.
4. Record each accepted result the moment its acceptance observation passes,
   as an inert note naming what was accepted and the evidence. A rejection
   becomes a concrete unsatisfied condition, and the smallest change follows
   from that condition — never from re-planning the whole set. Re-derive and
   re-store the obligation set only when observed evidence changes the
   request's structure; that is a new derivation, not an update.
5. Cut at settled milestones exactly as `compact.md` states. The checkpoint
   index names the obligation index, every accepted result, the standing
   candidate, and the evidence the continuation needs.
6. Finish on the completion predicate: every obligation has a visible
   accepted result satisfying its condition. Return the complete requested
   deliverable as the final words — in a closed call this final Block is the
   value delivered to the caller — never a plan, a progress report, or a
   pointer.

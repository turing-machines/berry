# Closed-value exchange and the consumer namespace

> **Status — design resolution, not yet an implementation contract.**
> Berry already has the complete graph-exchange atom. The missing product
> mechanism is not another Memory operation: it is a durable human name for an
> imported value. The minimal resolved form is the standing namespace Tree
> itself. Import admits a closure; binding its root at a path in that Tree
> retains it; a normal declaration makes the new namespace the
> standing one. This document derives that form and the consumer surface it
> supports. It should enter `ARCHITECTURE.md` only with its implementation and
> witnesses.

## 1. The actual question

Berry must serve two audiences without inventing two memories:

- the machine needs authenticated immutable values and complete causal input;
- a person needs files, folders, skills, saved results, and a clear answer to
  "where is this?" and "will I still have it later?".

Showing a Merkle DAG to a consumer fails the second requirement. Replacing the
DAG with filenames fails the first. The correct separation is:

```text
Memory identity       Address and closed graph
human arrangement     Tree labels and paths
consumer presentation Files, Skills, Artifacts, Saved
transport             Bundle
external compatibility FileGraph read/write
```

Only the first two lines are durable graph facts. The remaining lines are
projections and boundary compositions.

## 2. What already exists

The current machine already contains almost the whole substrate:

| Need | Standing Berry form |
|---|---|
| immutable identity | `Address` |
| opaque bytes | `Blob` |
| typed byte value | `Payload` (`bytes` Block plus Blob chunks) |
| finite named directory | `Tree` |
| finite ordered collection | `Sequence` |
| complete dependency set | `Graph.closure(roots)` |
| lossless machine exchange | `Bundle.export/import` |
| normal file/folder ingress and egress | `FileGraph.read/write` |
| machine-to-machine delivery | signed peer Bundle plus local input |
| consumer file viewing | one attachment projection over Payload/Tree |
| bounded historical lifetime | independent complete epochs |

The current gaps are product-level but semantically important:

1. `POST /bundle` imports bytes and returns roots, but does not make those roots
   reachable from the selected head.
2. An imported root has no durable human name unless a later Block refers to
   it through a labelled Tree.
3. Glass can export a Tree Bundle but cannot import one.
4. Glass can upload individual Payloads but cannot construct a folder Tree
   from a browser or desktop directory selection.
5. There is no consumer distinction between "used in this conversation" and
   "saved in my namespace".
6. A single file's filename is not part of its Payload identity. A Bundle of
   that bare Payload therefore preserves the bytes and media type, but not the
   name it wore at the sender.
7. The current namespace is assembled from seed on power-on. Interactive user
   additions require an explicit composition law so a later seed upgrade does
   not replace them.

## 3. The exchange algebra

Let one epoch Memory be the partial map:

```text
sigma : Address partial-> Entry
Entry = Block | Blob
```

For a finite, ordered, non-empty root vector `R`, define:

```text
C_sigma(R) = down(R) = closure_sigma(R)
```

`C_sigma(R)` is a finite down-set: every parent of every Block in the set also
belongs to the set. A Bundle is exactly:

```text
Bundle_sigma(R) = Encode(R, TopologicalOrder(C_sigma(R)))
```

The topological order is deterministic and parent-before-child. The roots are
part of the encoded value; a Bundle is not an unrooted bag of blocks.

### 3.1 Export

```text
export_sigma(R) = Bundle_sigma(R)
```

It is defined only when:

- `R` is non-empty and contains no duplicate Address;
- every root stands in `sigma`;
- the complete finite closure stands and verifies.

Export never adds a graph fact and never chooses a human filename.

### 3.2 Import

Given a decoded and verified Bundle `B = (R, C)`, import extends a destination
Memory parent-first:

```text
import(sigma, B) = sigma union C
```

where equal addresses must have equal verified bytes. A different value at the
same address is impossible under the address law.

The required properties are:

```text
address preservation
  every imported entry keeps its Address

closure preservation
  closure_(sigma union C)(R) = C

idempotence
  import(import(sigma, B), B) = import(sigma, B)

convergence
  importing lawful Bundles in either order yields the same partial function

round trip
  export_(sigma union C)(R) = B

monotonicity
  import adds standing entries and edits none
```

A physical write can tear. This does not require a transaction record: every
entry is immutable, verified, and admitted parent-first; a retry is
idempotent. Entries written before a failure are unreachable residue until a
root is later retained and may be collected with their epoch.

### 3.3 Import is not retention

This distinction is the center of the design:

```text
import(B)          -> the values stand
namespace[path] = root -> a person and the machine can find them
declare(namespace) -> that name is reachable from the durable head
```

Import alone must not silently install a skill, alter a model context, or make
an arbitrary foreign history part of the local execution line. It only admits
verified immutable values.

The atomic user-visible commit is the final declaration. Every Bundle entry
and every newly constructed Tree stands before the selected head moves. A
failure before that move changes no visible namespace; retrying repeats the same
immutable appends.

## 4. Values that may cross a consumer boundary

Core Bundle exchange can carry any closed graph, including a machine trace.
Consumer sharing, namespace retention, and epoch transfer need a stricter
predicate.

Define the direct value references of a Block:

```text
refs(data body)  = its ordered typed block parts
refs(bytes body) = its ordered chunk leaves
```

Then a Block is **inert** when:

```text
body.kind is data or bytes
and
parents = unique(refs(body))
```

There is no extra causal lead hidden beside its represented value edges. A
root is **portable** when every entry in its closure is an inert Block or a
Blob:

```text
Portable_sigma(r) iff
  for every e in closure_sigma({r}): e is Blob or InertBlock(e)
```

Consequences:

- Payloads are portable;
- canonical Trees and Sequences over portable values are portable;
- routines and skills stored as text Payloads or data are portable;
- an `input`, `output`, `result`, frame head, or declaration is not portable;
- an answer's words can be saved only after they are materialized as a new
  inert value, normally a `text/markdown` Payload;
- a result carrying one portable value projects to that value; the result
  envelope itself does not cross;
- attaching a causal record to a Tree does not launder it into a portable
  value.

This is declassification, not copying a chat record. It is the same value/history
separation required by an epoch cut.

### 4.1 Two deliberately different export surfaces

```text
Share / Save
  portable values only
  consumer-safe preview
  no causal transcript by accident

Machine archive / diagnostics
  any complete closure
  advanced operation
  may include the whole conversation and its dependencies
```

Both use the same Bundle codec. They differ only in the policy that selects
roots. The distinction belongs in World/server/product policy, not Memory.

## 5. One root of human names

### 5.1 Rejected: another mutable catalog

A database of `name -> Address` beside Memory would introduce:

- a second durable root;
- synchronization between catalog and graph;
- another migration and recovery format;
- a separate answer to whether a value is retained;
- special epoch transfer logic.

This is precisely the state duplication Berry's graph avoids.

### 5.2 Rejected: infer saved values from all history

Scanning every chat for attachments or "save" prose makes retention depend on
a reverse index and on an interpretation of historical words. It also makes
"remove this saved name" impossible to state without another overlay.

### 5.3 Rejected: a reserved retention subtree

A reserved retention child would merely wrap the namespace's existing finite
map in another finite map:

```text
namespace[reserved][path] = value
```

The outer edge adds no identity, retention, exchange, or access property that
the namespace does not already have. It would be product vocabulary frozen as
graph structure and is therefore sugar.

### 5.4 Resolved: the standing namespace is the human name root

The namespace is already the machine's single named value root, already linked
from its declaration, already included in context compilation, and already the
value transferred into a new epoch. Saving a value is exactly:

```text
namespace[path] = value
```

Files, folders, skills, routines, and artifacts may occupy ordinary paths in
that one Tree. Product sections can group or filter them by shape and use, but
no category name is reserved in identity. A user may arrange folders however
they wish.

This does not flood the model window. Context compilation projects only the
root namespace's stable labels, addresses, and structural summaries. Value
content remains behind its Address and enters the window only through an
explicit read or another ordinary graph reference.

The ownership boundary is exact:

```text
the installation owner selects the namespace
the durable head selects which namespace version is current
seed supplies only the initial namespace at birth
```

Once a machine stands, its namespace is user state. A later application seed
must not silently replace or merge it. There is no deterministic two-way merge
between a changed shipped seed and a changed user namespace without another
base account or a conflict policy that can destroy one side. Updated built-in
routines therefore enter through the same explicit, previewed namespace edit
as any other package. Changes to tools, model, or capabilities may append a
new declaration while preserving the standing namespace.

### 5.5 Namespace mutation is path copying

For current namespace Tree `N`, path `p`, and portable value root `v`:

```text
put(N, p, v)    -> N'
remove(N, p)    -> N'
move(N, p, q)   -> N'
mkdir(N, p)     -> N'
```

These are finite Tree transformations. They append only the changed Trees on
the path to the root; unchanged children retain their addresses. Rename and
move do not copy file bytes. A finite edit set is applied as one value so a
move cannot expose both halves as separate durable states.

After `N'` stands:

```text
D' = ordinary declaration(N', prior = head)
head := D'
```

The register algebra is unchanged: a later declaration changes `tag` and
`head`, preserves the standing `base`, and opens no frame.

The first implementation should require a quiescent top-level boundary, as
epoch rotation does. A later boundary-staged implementation may improve
latency, but it must still commit one complete declaration and cannot let a
model pass observe half a namespace edit.

For multiple clients, a mutation request names the namespace root it observed.
If it is no longer current, the server refuses with a conflict and the client
re-reads. This is optimistic comparison against the graph fact, not a lock
table or revision counter.

## 6. Names, identity, and packages

An Address identifies content. A Tree label identifies where a person arranged
that content. They are intentionally independent:

```text
rename -> new containing Tree, same value Address
move   -> new ancestor Trees, same value Address
copy   -> another label to the same Address
edit   -> new value Address and new ancestor Trees
```

A bare Payload has no filename. Therefore consumer export wraps every selected
item in one named Tree before producing a Bundle:

```text
one item     Tree { chosenName -> value }
many items   Tree { eachChosenName -> eachValue }
folder       Tree { folderName -> folderTree }
```

This one-root Tree is the **consumer package profile** of Bundle. It is not a
new transport or memory type. The core retains multi-root Bundle exchange for
machine and protocol uses; the ordinary file picker sees one self-naming
package.

Optional authorship can wrap or accompany that root with Berry's existing
signature value. Hash verification proves integrity, not who made a skill.
Signature display must say exactly which key signed which root. Importing a
signed package still grants no Tool or host authority.

## 7. Consumer vocabulary

Glass should not expose the storage vocabulary by default:

| Product word | Derived form |
|---|---|
| File | Payload bound by one Tree label |
| Folder | Tree bound by one Tree label |
| Skill | portable text value or Tree used as model instructions |
| Artifact | any portable value the user named in the namespace |
| Berry package | Bundle whose consumer root is one named Tree |
| Saved | reachable from the current namespace |
| In this work | reachable from the current execution line but not the namespace |
| Remove | create a namespace version without that binding |
| Delete permanently | future epoch/retention operation, never an alias for Remove |

`Closure`, `Address`, `Bundle root`, provenance, and signatures belong under a
Details or Advanced view. They remain available because consumers sometimes
need proof and support needs diagnostics; they are not navigation concepts.

## 8. The consumer surface

### 8.1 Information architecture

The default product has two semantic places:

```text
Work   conversations and current computation
Saved  the current namespace rendered as familiar files and folders
```

Memory/graph inspection remains an advanced diagnostic surface. It is not a
substitute for the Saved surface.

The Saved screen is a familiar file browser over the standing namespace Tree:

- breadcrumb path;
- list/grid toggle;
- search as a disposable index over roots;
- add file, add folder, import Berry package;
- new folder;
- rename, move, duplicate binding, remove;
- share/export;
- Details with address, media type, size, provenance available to the extent
  the value itself records it, signer, and package integrity.

No UI operation mutates an existing file or folder. Glass presents normal
verbs while the implementation creates a new value and new ancestor Trees.

### 8.2 Status must answer the retention question

Every artifact card in chat needs one of two truthful states:

```text
Saved
Only in this work
```

The second does not mean "already deleted". It means the value is reachable
from the current epoch's execution record but is not selected by the namespace
for transfer to a future epoch. The primary action is `Save`, not `Pin hash`
or `Retain root`.

Removing an item says `Remove from Saved`. A separate advanced retention
screen explains that old epoch data remains until its retention window expires
or the owner performs an epoch erasure. The product must never claim immediate
secure deletion for a Tree unlink.

### 8.3 Add file or folder

```text
pick/drop external file tree
  -> FileGraph normalization to Payload/Tree
  -> preview name, type, size, destination
  -> bind portable root at the selected namespace path
  -> one new namespace declaration
```

Desktop can use a native directory picker. Web can use a directory-capable
picker where available and upload relative path segments. The server creates
the canonical Tree; the client never reimplements Tree hashing.

Adding an item to a chat and saving it in the namespace are independent
choices. A composer upload may be sent without saving. `Save` later reuses its
standing Payload Address and copies no bytes.

### 8.4 Save a model result

If the selected thing is already a portable carried value, the namespace
binds it directly. If the selection is model words or another trace record,
the server first derives an inert representation:

```text
assistant words -> text/markdown Payload
selected attachments -> named Tree or Sequence of their existing roots
```

The UI previews exactly what will be saved. It never saves an entire child
trace merely because the user clicked the child's final answer.

### 8.5 Install a skill

`Install skill` is not a new storage operation. It means:

1. verify a portable textual value or folder profile;
2. show its readable instructions, source, and signer if present;
3. choose an ordinary namespace path and bind it there;
4. make clear that the skill grants no capability by itself.

A skill can influence future model behavior when the root system chooses to
load or call it. That is why installation deserves a stronger confirmation
than saving an ordinary document even though both are the same graph value.

### 8.6 Import a Berry package

The flow is intentionally two-phase without a server-side staging database:

```text
upload Bundle
  -> decode and verify every address and closure
  -> idempotently import values
  -> return roots and a bounded structural preview

user confirms destination/conflicts
  -> bind selected portable roots in the namespace
  -> declaration commits visibility
```

Canceling after the first phase leaves unreachable immutable entries. They are
not installed, do not enter context, and may be collected with the epoch.

The preview states:

- package name(s);
- file/folder/skill profile where recognizable;
- total encoded and materialized sizes;
- item count and media-type summary;
- whether every selected root is portable;
- hash verification success;
- signature identity and roster/trust status, if any;
- name conflicts at the selected destination.

Foreign trace Bundles may be opened only through an Advanced machine-archive
flow. They cannot be installed as skills or ordinary saved items.

### 8.7 Share and export

One selection offers two conceptually different roads:

```text
Open in another app
  Payload -> original bytes
  Tree    -> external directory/zip through FileGraph and platform adapter

Share as Berry package
  selected named values -> one wrapper Tree -> Bundle
```

The raw road maximizes compatibility. The Berry package preserves addresses,
media declarations, sharing, arbitrary structured data, and exact closure.

Sharing with another Berry Machine can reuse the existing peer transport: the
sender signs the package/message closure, the receiver verifies and lands a
local input, and the recipient decides whether to save the carried value. A
received attachment is not silently installed.

## 9. Epoch interaction

The resolved namespace shape makes the retention rule simple:

```text
nextEpochRoots = closure(current namespace)
```

Before rotation, every value selected by the owner stands below the current
namespace root. The new physical epoch receives that complete portable
closure. It has no edge to the old physical epoch and no fallback to it. Equal
immutable values retain equal Addresses because their bytes are copied into
the new epoch and verified there.

Therefore:

- saving in the namespace selects a value for future epoch transfer;
- leaving a value only in chat leaves it governed by that epoch's history
  retention policy;
- removing a namespace binding prevents that name from selecting the value in a
  future epoch, unless another retained path still reaches it;
- rotating does not transfer open work or transcripts;
- expiring the old epoch cannot break the transferred namespace closure.

This is the consumer meaning of epochs: work history has a lifetime; the
namespace is what the owner carries forward.

## 10. Wire and implementation direction

No new Memory, Graph, or Processor operation is required. The minimal future
implementation belongs to Machine, World/server, and Glass.

### 10.1 Machine

- stop treating seed as an authority over the namespace after machine birth;
- apply one finite namespace edit at a quiescent boundary;
- append the changed ancestor Trees and one normal declaration;
- carry the current namespace through epoch rotation;
- expose the derived current namespace Address in the public state projection.

### 10.2 World/server

- centralize `Portable(root)` validation; epoch rotation, consumer export,
  peer attachments where required, and namespace admission must not keep
  separate approximations;
- keep raw `Bundle.export/import` as the closed-graph door;
- return a bounded preview after Bundle import;
- admit one finite, compare-against-observed-namespace edit request;
- create Trees server-side from uploaded relative file paths;
- materialize selected trace words as inert values before namespace admission;
- never expose a mutable path-to-address table beside the graph.

One possible wire shape for the single finite edit composition is:

```text
{
  against: <observed namespace Address>,
  changes: [
    { path: [<segment>...], value: <portable Address> },
    { path: [<segment>...], value: null }
  ]
}
```

This is not proposed as a Memory verb or frozen API spelling. Its purpose is
to show that put, remove, rename, move, and multi-file folder admission need
one atomic finite Tree transformation, not five durable mechanisms.

### 10.3 Glass

- add a first-class Saved or Files route rather than teaching consumers the
  Memory inspector;
- reuse the one Payload/Tree attachment renderers;
- lazy-read nested Trees through `/memory`;
- add import/export and native share affordances;
- show saved/unsaved state on chat artifacts;
- present name conflicts before commit;
- keep hash, closure, epoch, and signature detail available but secondary;
- localize presentation labels without changing Tree labels or identity.

## 11. Security and authority

The closure proves integrity and completeness, not benevolence.

1. Bundle decode verifies bytes and parent closure before admission.
2. Namespace admission accepts portable values only.
3. HTML remains source until the user explicitly opens its existing sandboxed
   view.
4. A skill is inert text at rest but may influence later model actions when
   used; its install confirmation says so.
5. Importing a skill grants no Tool, secret, network, filesystem, or peer
   authority. Authority remains composition-owned.
6. Signatures prove key authorship of one exact root; roster membership and
   user trust remain separate policy.
7. Names are untrusted text and never filesystem paths until FileGraph applies
   its segment rules at an external boundary.
8. Bundle and folder ingress retain finite byte, entry, depth, and path limits.
9. A raw machine-history Bundle is never mislabeled as a consumer package.

## 12. Rejected alternatives

### Filesystem as authoritative namespace

Rejected. It reintroduces mutable paths, races external edits, loses arbitrary
data values and authenticated closure, and creates a second truth beside
Memory. The filesystem remains an ingress/egress view through FileGraph.

### One Block kind per product object

Rejected. File, folder, skill, artifact, app, and package are roles and
profiles of Payload/Data/Tree/Bundle. New discriminators would duplicate the
same graph algebra and prematurely freeze product taxonomy into identity.

### Import automatically changes the namespace

Rejected. Verification is not user intent. It would let opening a package
install instructions, create naming conflicts, and alter future model context
without confirmation.

### Put every chat attachment in the namespace automatically

Rejected. It recreates infinite retention under a friendlier name and erases
the useful distinction between working data and selected human value.

### Store filenames inside Payload descriptors

Rejected. Equal bytes with equal media semantics should retain one value
identity regardless of where or under what name they were used. Tree owns
names.

### Cross-epoch pointer to a retained item

Rejected. A typed pointer retains or requires the old closure. The complete
portable value stands independently in the new physical namespace.

## 13. Required witnesses before contract adoption

At minimum:

```text
Bundle export/import is deterministic, idempotent, and address preserving
consumer export wraps names in one Tree
portable validation rejects every trace kind and every hidden lead
import without namespace binding changes neither head nor context
namespace put changes only changed path Trees plus one declaration
rename/move preserves the moved value Address
failed Tree construction or head selection leaves the prior namespace current
concurrent edit against a stale namespace root is refused
later seed changes do not overwrite the standing namespace
an epoch rotation reconstructs every saved item from the new namespace alone
an unsaved chat artifact is not transferred merely because it was visible
remove means unlink, never claims erasure
skill installation grants no authority
Glass import, save, share, and folder navigation use the same Payload/Tree face
```

## 14. Adoption order

1. Extract one shared `Portable` predicate and strengthen epoch witnesses.
2. Make seed a birth-only namespace initializer and preserve the standing
   namespace across ordinary restarts and epoch rotation.
3. Add the finite compare-and-apply namespace mutation at a quiescent boundary.
4. Project the current namespace Address on the wire.
5. Build the Saved browser from existing `/memory`, Payload, Tree, and
   attachment projections.
6. Add ordinary file/folder ingress and Save from chat.
7. Add consumer Bundle preview/import and named package export.
8. Add peer share/install affordances and optional signature trust display.
9. Add archive and erasure UI only when the cold/gone epoch mechanisms exist.

This order proves the ownership and reachability laws before adding a polished
surface that could otherwise promise persistence the machine has not earned.

## 15. Final doctrine

The complete form is:

```text
content identity  = Address
dependency truth  = closure(root)
human location    = path in Tree
lossless exchange = Bundle(closure(root))
ordinary exchange = FileGraph(value)
durable keeping   = reachability from namespace
history lifetime  = epoch policy
```

Or in product language:

> Chats are where work happens. The namespace is what the owner chooses to keep.
> Files, folders, skills, and artifacts are different faces of the same
> immutable values. A Berry package carries a selected value whole; adding it
> gives it a name in the recipient's namespace. Nothing is installed merely
> because its bytes were received, and nothing survives an epoch merely
> because it once appeared in a chat.

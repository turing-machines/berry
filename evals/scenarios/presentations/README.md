# Agentic presentation application stress scenario

The [first live trial and full-trace audit](first-run.md) records the initial
failure, independent defect reproduction and subsequent generic repairs.
The [interrupted second trial](second-run.md) records native download dialogs,
the guest/evaluator ownership repair and independent Windows verification.
The [manual machine trace audit](manual-trace.md) records independent user testing,
the strict-schema failure and repairs to file editing and preparation discovery.
The [main-branch flow audit](main-flow-audit.md) records the Luna desktop trial's
discovery-only planning dead end and the candidate/dependency flow corrections.
The [component-flow audit](component-flow-audit.md) records the interrupted Opus
trial's repeated invalid reports, source regrouping and generic repairs.
The [model-only flow audit](model-only-flow-audit.md) records two trials of the
model-only builder: a passing product journey whose installation selected
content without a launcher, a correctly gated delivery whose single observation
missed two application defects, and the builder's rewrite as a native
develop, verify and evaluate loop.

Research checked on 2026-10-01. These are documented product capabilities,
not independent measurements of the vendors' reliability or internal designs.

## Market evidence

| Product | Documented workflow | Consequence for this scenario |
| --- | --- | --- |
| [Manus Slides](https://manus.im/docs/features/slides), [native PowerPoint mode](https://manus.im/blog/manus-ppt-slides) | Research and source material become slides; conversational revisions and template input are supported. The newer PowerPoint mode directly authors native PPTX, including chart data, tables and masters; charts have an in-app data editor. | A screenshot deck is insufficient. Verify editable objects and actual exported content. |
| [Genspark AI Slides](https://www.genspark.ai/helpcenter/ai-slides) | Outline, slide canvas and chat share a workspace. Users select elements for scoped chat edits, annotate changes, or manually move, resize and edit objects. Export includes PPTX and PDF. | Selection must reach the agent, and an edit must preserve unrelated slides. |
| [Gamma Agent](https://help.gamma.app/en/articles/15002203-how-do-i-create-with-agent-in-gamma) | Conversation leads to a brief, outline and generated presentation. Targeted revisions coexist with manual editing; restyling is distinct from regenerating content. | Preserve manual changes across later model decisions. Chat is not the document store. |
| [Microsoft Copilot editing](https://support.microsoft.com/en-us/office/copilot-frontier/get-started-editing-with-copilot-in-office), [PowerPoint entry point](https://support.microsoft.com/en-us/office/foundations-experiences/copilot-dab/the-copilot-dynamic-action-button-in-word-excel-and-powerpoint) | Agent-assisted creation and editing live inside the Office application, with a chat pane beside the document. Availability depends on subscription and rollout. | An agent can use an established editing engine; creating another editor is not a fundamental requirement of agent execution. |
| [Plus AI Presentation Agent](https://plusai.com/features/ai-agent-for-presentations), [release description](https://plusai.com/blog/announcing-the-plus-ai-presentation-agent) | Free-form requests edit existing PowerPoint decks, improve formatting and messaging, and use existing templates and slide libraries. | Agent operations should address retained content instead of replacing the entire artifact on every request. |
| [Canva integrations](https://www.canva.com/newsroom/news/deep-research-integration-mcp-server/) | External AI conversations can create, preview and revise editable designs and use brand context; the designs remain editable in Canva. | UI placement and agent identity need not own separate copies of the document. |
| [Beautiful.ai creation](https://support.beautiful.ai/hc/en-us/articles/12885226948109-Creating-a-presentation-with-AI) | An editable outline precedes slide generation. Users can revise that outline directly or through chat. | Planning, content generation, editing and rendering are distinguishable operations. |

Our inference: the common product boundary is a persistent editable document
shared by graphical and agent operations. There are two delivery paths: a new
editor with an agent, or an agent integrated into an existing editor. None of
these sources establishes Berry's superiority or discloses every vendor's
storage, concurrency or recovery guarantees.

Research supports separating semantic correctness from appearance.
[PPTArena, v3](https://arxiv.org/abs/2512.03042v3) evaluates real deck edits using
both structural differences and visual judgments; its proposed agent combines
planning, programmatic operations and checking. [Talk to Your Slides, v5](https://arxiv.org/abs/2505.11604v5)
operates on the application's structured object model for text and formatting
tasks instead of driving every change through pixels. We adopt neither system's
reported performance as a Berry result. Their relevant lesson is to verify the
document and its rendered result separately, and to give an agent precise edit
operations over retained state.

## Architectural interpretation

The slide deck, its elements, themes and export rules belong to the authored
application. Model-directed planning and reviewing belong to its composition.
Rendering and applying an accepted document edit need no model decision.
Berry should provide the same resources and guarantees to a presentation editor,
a diagram editor or an inventory application.

| Requirement | Existing boundary to exercise | Evidence that would justify a repair |
| --- | --- | --- |
| One document for manual and AI edits | State with expected versions, or explicitly owned process storage | A stale model result overwrites a newer user revision; determine whether the application omitted the version check or the machine accepted a mismatched version. |
| Context for a selected edit | Ordinary structured routine input and retained calls | The UI selected one item but the delivered input names another, or a later output applies to an unrelated document. |
| Long model work beside a responsive editor | Existing asynchronous calls, receipts, process IO and output observations | A pending inference prevents independent UI operations, or the reply loses its original recipient. |
| Durable application lifetime | Service ownership, restore configuration, retained prepared exports | Reopening starts a replacement document, loses exact bindings, or repeats an accepted edit. |
| Export and assets | Granted process libraries, ordinary files and HTTP responses | The editor succeeds internally but the actual user cannot retrieve its output or retained resources. |
| Generic authoring guidance | Shipped developer instructions and observed tests | The builder repeatedly invents unavailable APIs despite exact contracts, or accepts only its own report without exercising the application. |

These are candidate diagnostic boundaries, not claims that these failures exist.

An established document API makes the concurrency boundary concrete.
[Google Slides batchUpdate](https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/batchUpdate)
addresses one presentation, validates its requests before applying them, applies
the batch atomically, and can require an exact `requiredRevisionId`. A revision
mismatch refuses the write. Its [batch guide](https://developers.google.com/workspace/slides/api/guides/batch)
also preserves subrequest/reply order. This is evidence for precise document
operations and revision admission, not evidence that every AI editor uses this
implementation. For Berry, the corresponding future witness is a delayed model
result arriving after a human edit: the application's mutation must preserve the
newer document or report a conflict using existing versioned storage. The model's
successful response alone must never authorize an unconditional overwrite.

The baseline checks serial editing and orderly restart. After it passes, add
separate scenarios for a manual edit while AI is pending, two documents with
concurrent jobs, imported source documents and charts, and interruption during
an accepted edit. Those establish stronger guarantees than merely increasing
the number of slides. Keep their results distinct from the baseline.

## What the builder must create

The exact English request is `goal.md`. This evaluates a reusable application,
not the builder producing one presentation file. The builder chooses its code,
native routines, storage and libraries using the ordinary machine. The harness
does not provide application source, fix its files during a trial, or call its
model directly. Accessible names are a public interaction contract, not an
evaluation-only endpoint. No presentation concept belongs in Control.

The user journey starts with first-run setup in an isolated Windows desktop,
opens the shipped developer, submits the request once, and waits for its final
result. It then opens the created application's running service in Resources.
Development acceptance and application behavior have separate required grades.
A retained runnable candidate is still exercised when its development review
refuses; passing those interactions cannot waive the failed review. If no
unambiguous candidate is available, the product journey fails explicitly.
All product mutations use its UI. Owner API reads and the final History closure
provide independent execution evidence.

| Gate | Witness |
| --- | --- |
| Delivered application | Developer's completed work; the requested agent listed by the machine as an installed launcher entry after the external restart; one unambiguous running process with its own granted recipient; real editor and chat controls. |
| Actual authoring | A fresh eight-slide request submitted after the builder finishes; UI, process and completed native generation in the same action interval. |
| Editable output | Downloaded PPTX parsed as an OPC ZIP, XML parsed by the browser, eight ordered slides with native text shapes and presenter notes. This is not an assertion of complete Office rendering compatibility. |
| Manual edit | Change the selected title, export the result, and prove no model call was admitted during that interval. |
| Scoped AI revision | Request a new selected title; verify the target changed, every other slide's text remained identical, and the previous manual title survived. |
| Undo and redo | Compare exported slide text after both operations. |
| Persistence | Reload the interface, restart the same isolated desktop/backend, reopen the service, and compare the exported document. |
| Continued use | A second AI revision after restart traverses the restored process and native model again. |
| Evidence | Retain all intermediate calls, downloaded files, screenshots, diagnostics and stage intervals, including failed trials. |

The baseline deliberately does not claim full PowerPoint parity: arbitrary PPTX
import, animation fidelity, collaboration between users, charts, huge decks and
crash-during-save recovery need additional scenarios. Screenshots are retained
for visual review; automated functional success is not a visual-quality verdict.
The export witness follows the presentation relationships and reads text shapes
and notes described in Microsoft's [PresentationML reference](https://learn.microsoft.com/en-us/office/open-xml/presentation/working-with-presentations).
It uses the browser's XML parser and the existing bounded archive reader;
it does not mistake ZIP entry order for slide order.

## Run and diagnose

The [DeepSeek flow audit](deepseek-flow-audit.md) records the complete failed
trial, its coordinator/evidence defects, mixed-edit Undo failure and regression
boundaries. Historical product results remain failed after the repairs.

```sh
taskset -c 0-3 npm run eval -- run evals/scenarios/presentations.ts \
  --desktop clients/desktop/release/win-unpacked \
  --resource eval-laptop --timeout-ms 7200000
```

Use the existing worktree build; rebuild it when runtime or shipped composition
changes need it. Never deploy the test to the user's profile. The two-hour trial
deadline is declared before launch, not renewed by retries. Wait for the trial
to finish, then review the whole trajectory. Classify findings by machine,
adapter, composition, client, provider, or evaluator; do not turn a selector
mistake in this journey into a machine fix. Preserve the failed experiment,
apply the smallest generic repair with an independent regression witness, and
run a new immutable trial.

For the 2026-10-02 model change, generation uses DeepSeek V4.1 Flash and
classification remains Jev. Pin a separate completed desktop distribution's
`resources/runtime/host/assemblies/assistant/machine.yaml` to
`openrouter-deepseek-v4.1-flash`, `openrouter-deepseek-v4.1-flash-stream`, and
`openrouter-jev` in both selected connections and model grants. Preserve its
other components, permissions and preinstalled agents. Update the build manifest
to identify these exact bytes before passing that distribution to `--desktop`.
The ordinary assistant's Luna preference remains unchanged. Changing only
`examples/machines/agent-builder/machine.yaml` does not change the desktop's startup assembly.

The separate live model-capabilities witness passed all four request/stream
connections for DeepSeek V4.1 Flash and GPT-6 Sol, including pixels, a native
Tool call and its result: `/tmp/berry-eval-ngw3f1/trials/001`. Its first fixture
attempt omitted model grants and refused before inference; that failed trial
is retained at `/tmp/berry-eval-5LP5RB/trials/001`. These are compatibility checks,
not a passed presentation-editor product evaluation.

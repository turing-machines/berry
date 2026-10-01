Build me a beautiful consumer presentation application with an AI slide agent,
running in this Berry machine. I want to create and keep many presentations,
see slide thumbnails and a large editable slide canvas, and chat with the agent
beside the slides. This is a reusable application, not a one-off presentation.

The web interface must be served by an authored process. Creating and revising
slide content must invoke the application's native model routines through the
machine's granted process connection. Use the configured model catalog. Ordinary
editing, selecting slides, saving, rendering and exporting should not require
inference. Keep credentials out of the application and browser.

I need these working features:
- Create an eight-slide presentation from a detailed chat request, including
  presenter notes. Choose coherent layouts, typography and colors.
- Select individual slides, edit their title and notes manually, and ask the
  agent to revise only the selected slide. Preserve other slides and prior
  manual edits. Explicit requests to change a title exactly must be honored.
- Undo and redo edits. Save automatically, survive a page reload and a machine
  restart, and continue editing afterward. Keep each presentation independent.
- Export an ordinary editable .pptx with real text shapes and presenter notes;
  do not rasterize every slide into a single image. You may use suitable existing
  libraries for document export.
- Show meaningful busy, saved and failure states. Handle agent errors visibly
  without losing the last accepted document. Avoid native blocking dialogs.

Make the controls accessible: slide-selection buttons named "Slide 1", "Slide 2",
and so on; fields labeled "Slide title" and "Speaker notes" for the selection;
a chat textbox labeled "Message" and a "Send" button; "Undo", "Redo" and
"Export PPTX" buttons. Manual fields should save on blur. Enable Export PPTX
only when the document is saved and no pending edit remains. The chat should
accept a creation request directly on first opening without a setup wizard.

Use your judgment on the name and visual design. Install the finished agent,
leave its application service running, and explain how to open it. Test its
actual UI-to-process-to-agent chain, editing, export and persistence before
claiming it is complete. Leave one clearly identifiable application service;
stop temporary debug services. Do not ask me to provide infrastructure details.

Verification ownership: the evaluator outside your machine will stop and restart
the whole isolated host after delivery and verify the saved presentation through
the UI. Before delivery, verify page reload, stop/start of your owned application
service with unchanged data, and its restoration configuration. Do not terminate
the host running your own development work or claim the external restart check
has already passed. The application's machine-restart requirement remains part
of the external product acceptance.

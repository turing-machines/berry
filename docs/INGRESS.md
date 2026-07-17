# Ingress — the jail's public doors

A machine's jail can RUN a web service (a SERVICE resident —
`connect(name, command)`, docs/TRANSPORT.md THE SERVICE: its stdout is
mail, restore re-stands it), but a jail with no published port is
unreachable by design: `docker run` takes no `-p` unless ingress is
dialed, and docker publishes ports only at container boot — there is
no lazy hole. That structural fact IS the wall (GOAL.md: walls are
what must hold when the model is adversarial): no dial, no publish
flag, nothing to filter.

## The three layers (the RESOURCES.md placement, applied)

- **machine** (open source): `COMPUTER_INGRESS` = publish addresses
  (`ip:port`, or bare loopback ports), slot i published as jail port
  8080+i; `INGRESS_URL` = the public URL per door. The DockerComputer
  publishes at boot and TELLS the truth on its surface — /machine's
  computer line names each public port and its URL, so the model hands
  the user a working address instead of probing. A self-hosted
  operator sets both knobs and runs their own edge.
- **fleet** (the hypervisor): `FLEET_INGRESS_URL` is the door's URL
  template, `*` the label (`https://*.m.berry.dev`; dev:
  `http://*.m.localhost:9700` — browsers resolve `*.localhost`). The
  catalog's `computer.ingress` is a COUNT; the fleet materializes it
  into concrete addresses and URLs in the machine's resources.json
  (cloud/ingress.ts — each machine's doors live on its OWN loopback
  address, doorHost from the machine's port index, never stored, the
  same numbers at every rewrite; one address per machine is what keeps
  the allocation off any shared port range — the loopback /8 carries
  millions). The edge routes `m-<index>[-<jailport>].<domain>` back to
  that address — verbatim proxy, WebSocket upgrades spliced as raw
  TCP, with ONE deliberate exception (frameWiden, below). Unset
  template = no doors anywhere, whatever a plan says.
- **billing** (the shop): doors ride the paid plans only ($20 → 1,
  $100 → 2, $200 → 4; free → none). A plan change rewrites
  resources.json and parks the machine; the next request re-stands the
  jail with the new doors.

## The platform's port, and the watched bind

The doors are the machine's, so the machine LEASES one: a
resident's env carries `PORT` (a door neither leased to another
resident nor already listened on — the twelve-factor convention
the world's software already reads) and `PUBLIC_URL` (that door's
public face), injected by the jailed adapter at the transport
spawn. A service that binds `$PORT` answers the world with no
further ceremony; the surface (`assigns`) states the offer so the
doors phrase `$PORT` truthfully.

The offer is a LEASE, taken synchronously at the spawn and freed by
the death (swept whole at a jail power-down): two parallel stands
can never be offered one door, and doors recycle by physics. Doors
exhausted → NO offer, never a busy door — an EADDRINUSE fight
between two told-the-same-port servers is the exact instability
leases end. The grant is said at the stand (the connect answer:
"Its env carries PORT=8080 (public at …)" or "no door stood free"),
the holders are named when the doors run out (`leases()` on the
computer surface), and `$PORT` stays SYMBOLIC in commands — a
restore re-claims the RECORDED door (the lease is the journal's own
fact), so the same command binds the same public address every life.
A re-stand's bind verdict is GLASS, never mail: the machine keeping
its own record answers no act, and a letter would wake the model at
every boot and every park/wake cycle — the model then speaks into
the stander's chat unasked (the observed spam this law ends). The
letter returns exactly when the record's promise BREAKS — the
recorded door lost, loopback-bound, or bound elsewhere: the URL the
user holds moved, and the wearer must hear it (machine/residents.ts
#inspect).

And the bind is OBSERVED, not assumed: the adapter reads the jail's
LISTEN table (`/proc/net/tcp{,6}` — `listening()` on the computer
surface, with loopback-only binds apart on `loopbacks()`: the
published door forwards to the jail's interface, never its loopback,
so a server on 127.0.0.1 holds the door's number and answers nobody
through it), the resident organ diffs both at a service's first
voice lines against the snapshot taken at the stand, and MAILS the
verdict to the wearers — THE LINK when a door was taken, the
private-port warning, or the loopback warning with the bind knob
named (0.0.0.0) when the address is the mistake. THE LINK letter
teaches BOTH directions of the door: the private spelling opens for
nobody outside, and the public URL publishes toward the WORLD alone
— from inside the jail it is not warranted to open at all (dev's
`*.localhost` lands on the jail's own empty loopback), so the
author's own check rides `http://127.0.0.1:<jail port>` while the
machine's knock vouches through the door itself. The observed live
failure that clause ends: an author probing the public URL from exec
and the browser, refused every time, and a healthy standing server
diagnosed as down.

When a door IS taken, the machine LOOKS THROUGH it once before it
vouches (`knock()` on the computer surface): one bounded GET on the
door's own publish address — the exact path the edge forwards, Host
as the door's URL spells it — and the letter carries what was READ,
never more (CANON §11: the truth about the world is read, not
inferred). An HTTP status is said as a fact beside THE LINK — a 2xx
is the working page, a 404/5xx is named at the one moment the cure
is one look away (the observed live failure this seam ends: a LISTEN
socket over an empty directory, THE LINK handed whole, and the user's
first click answering 404); a socket that accepts without speaking
HTTP is said as that (a raw-protocol server is legitimate); a probe
that could not see says nothing — best-effort eyes, never a wall,
and never a second author of the verdict. The link is COMPOSED by the machine, never by the
model: the organ harvests URLs from the service's own voice, and a
printed URL whose port is the bound jail port is the same socket in
private spelling — its path?query grafts onto the door's URL and the
letter says the working link verbatim. This catches the hybrid real
software composes (the `$PUBLIC_URL` host glued to the private
`$PORT` — a spelling that looks public and opens for nobody). A
server that binds before announcing draws the link in a single
follow-up letter the moment its URL is printed; the watch is bounded,
so an access log echoing request URLs later never draws mail. The
failure this seam ends: the model relaying whatever URL the server
printed — a dead link composed while the teaching sat in context.
Words teach; the letter arrives at the exact moment the mistake
exists, with the working link said whole.

## One server, one bind

The whole chain from the user's browser to the service forwards
VERBATIM — Host untouched, cookies through, WebSocket upgrades
spliced as raw TCP — so the service's own security assumptions
(Host/Origin coherence, cookie scope, a key in its URL) hold end to
end. THREE deliberate exceptions, each named because verbatim is the
law. (1) Frame-blocking headers (X-Frame-Options, CSP
frame-ancestors) are WIDENED by exactly the machine's own window
origins (cloud/ingress.ts frameWiden, keyed to
`FLEET_MACHINE_ORIGINS` — the same knob that names the windows for
CORS; the dev `*` drops the frame wall entirely). The app's browser
pane is the machine's own glass: it must frame what the machine
serves, or every hardened dashboard draws "refused to connect" inside
the product's own window — while the clickjacking wall the service
declared against every OTHER site stands as declared. (2) An
unpublished door answers with `x-robots-tag: noindex` — crawlers stay
out until the owner's explicit 'public' lifts it. (3) An
identity-encoded text/html page gains the PANE SCRIPT appended at the
stream's end (cloud/ingress.ts paneScript; the edge asks the server
for identity encoding to keep this honest — one that compresses
anyway serves verbatim): a dozen inert lines that, inside the
window's browser pane, post the page's address to the window at every
navigation — the industry's embedded-preview shape (a cross-origin
frame cannot be read; postMessage is the one lawful voice across that
wall, and the pane trusts only the active door's own origin), dead
weight outside any frame. Every other header and byte rides
untouched. That verbatim chain is why the service BINDS THE DOOR ITSELF:
every server has a bind knob (a flag or an env), adopted software is
TOLD its port through that knob, and a model-authored relay between
a private port and the door is never the shape — a relay
re-terminates HTTP, rewrites Host, and breaks exactly what the edge
preserves (the page opens, the clicks never arrive), while chasing a
random private port breaks at every restart. The URL handed to the
user is the door's URL with the service's own path?query grafted on
— the host:port a service prints names its private bind inside the
jail. The teaching lives in boot/service-skill.md (THE PUBLIC DOOR);
the glass restates it on the computer's surface and at the stand
(the connect answer's doors line).

The cookie is the web glass's second wall (framing was the first),
and the edge cannot widen this one: a door page that bootstraps its
auth into a SameSite cookie (the common key-in-URL → cookie →
redirect shape) works inside the window's iframe pane only when the
window and the doors are ONE SITE — a browser never sends a SameSite
cookie in a cross-site frame, and the third-party-cookie phaseout
closes even the SameSite=None escape, so no header rewrite helps
without breaking verbatim. Placement is the cure: production serves
the window at app.<DOMAIN> over doors at *.m.<DOMAIN> — one site,
<DOMAIN> — and dev mirrors it by opening the window at
app.m.localhost over the *.m.localhost doors (one site, m.localhost;
plain localhost is a DIFFERENT site — localhost is a bare public
suffix — and every door cookie dies in the pane there). The desktop
shell stands outside this wall: its native view is a top-level
context, first-party wherever the window is served.

## The trust stance

A door is PUBLIC and unauthenticated at the edge — that is the point
(the user's browser must reach it without a fleet session). Existence
is the wall (the plan decided it), auth is the service's own business
(a key in its URL, its own login), TLS terminates at the operator's
edge (a wildcard cert over the ingress domain), and the subdomain
label carries the machine's numeric index — DNS is case-insensitive,
so the mixed-case account id never rides a hostname. Doors answer 502
in words while the machine is parked (the jail died with it); a
standing service pins the jail awake, so it stays reachable exactly
as long as it stands — and restore re-stands it after any reboot.

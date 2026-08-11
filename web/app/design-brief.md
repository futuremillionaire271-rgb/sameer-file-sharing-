# qrbeam — design brief

**Design read.** For someone standing at their computer with their phone in
their hand, wanting one file to cross the gap in the next twenty seconds. The
register is calm competence, not celebration: the product should feel like a
tool that has done this a thousand times.

**Concept spine.** *The hand-off.* The page is a counter between two people:
one side puts something down, the other picks it up, and the counter is wiped
at the end of the shift. Every element is either the token that identifies the
counter (the QR and its code) or the queue of things waiting on it. Nothing
persists, and the interface says so out loud.

**Delivery tier.** `editorial` — user picked "Straight to the tool" at intake.
The product is opened repeatedly and used in seconds, so the craft budget goes
into the pairing token, the transfer queue, and state legibility rather than a
scroll journey the user would have to sit through on every visit.

**Animation mode:** `non-animated` — user picked "Straight to the tool" at intake.

**Locked palette.**

| Token | Hex | Role |
|---|---|---|
| `--ink` | `#0E0F13` | Page ground, cool and near-neutral |
| `--surface` | `#171922` | Panels |
| `--surface-2` | `#1E2130` | Wells: drop target, queue rows |
| `--line` | `#2C3040` | Borders |
| `--text` | `#EFEBE4` | Warm bone type on cool ground |
| `--muted` | `#98A0B2` | Secondary type |
| `--accent` | `#FF5C7A` | Signal rose: the token, the primary action |
| `--ok` | `#5FD08A` | Semantic only: a completed transfer |

*Defense:* the ground is a cool blue-black and the type is a warm bone, so the
two never read as the same grey — the panels sit on the page instead of
dissolving into it. Signal rose is the one saturated thing on screen and it is
spent exclusively on the pairing token and the send action, which are the only
two things a visitor ever needs to find. Green appears only as state, never as
brand, so "done" is never confused with "do this". This avoids the banned
families: not graphite/orange, not near-black with a neon cyan/blue/green
accent, not beige/brass, not violet glow, and deliberately not the cool
grey-and-blue of the earlier piece in this session.

**Locked type.** Display and body in **Archivo** (400/500/600/800) — a
grotesque with slightly condensed capitals that holds up at the 28px code size
without feeling like a UI default. Data, labels, and the pairing code in **IBM
Plex Mono** (400/500/600) with `tabular-nums`, because the code is read aloud
and typed by hand, and file sizes tick upward in a column. No serif: nothing
here is editorial.

**Section plan.** One screen, two panels, no scrolling on desktop.

1. Masthead — mark plus the expiry promise (stated before anything is sent).
2. Token panel — QR plate, the code in two groups of four, primary send action.
3. Queue panel — drop target, outgoing transfers with progress, inbox with save.
4. Footing note — where the bytes go and who can reach them.

Eyebrow budget: 2 (`Scan from your phone`, `Transfers`); used 2.

**Asset plan.** The QR is generated at runtime by the site's own encoder rather
than fetched as an image, so it is correct for whatever host the page is served
from and costs no request. Favicon and the launch cover are generated for the
listing card.

**CTA inventory.** Three actions, three identities, no shared button class:

- `Choose files to send` — filled rose slab, full width, the only filled
  control on the page.
- `New code` — quiet outline strip beneath it, mono and uppercase, sized to
  read as an escape hatch rather than a peer of the primary action.
- `Save` — rose outline pill on each inbox row, shaped unlike either of the
  above because it repeats and must not compete with the primary action.

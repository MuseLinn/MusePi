---- MODULE LaneSwitch ----
EXTENDS Naturals
\* Lane-switch atomicity (#W382), modeled on `selectionLaneSync` +
\* `commitSelection` in apps/desktop/src/app.tsx and the role seed read in
\* `useAgentRole` (packages/client-core/src/lib/agent-role.ts).
\*
\* The property under test: at every STABLE frame (no async row read
\* outstanding), the lane the surface shows (`shown`) is the lane the
\* selection committed (`committed`). Two pick shapes exist in the code:
\*
\* - Seeded pick: the click already knows the lane (opener seed or the
\*   shell's published row). `selectionLaneSync` folds seed + destination
\*   into the SAME commit, so the first painted frame is the target lane.
\* - Unseeded pick: nothing is known synchronously for the new session,
\*   so the surface paints the coder fallback while the row read is in
\*   flight (`pending`), and the effect-side sync corrects `shown` when
\*   the row lands. The mismatch is transient BY CONSTRUCTION and is
\*   excluded from the invariant by the `pending` guard — that is the
\*   W301 evidence shape (seeded = first frame correct; unseeded =
\*   fallback then correct).
\*
\* `DropWrongCorrection` exists solely so the unsafe configuration can
\* pin the correction landing on the PREVIOUS lane (a stale seed read
\* winning the race) and closing `pending` anyway — the stable frame
\* then disagrees with the committed selection forever.
CONSTANTS MaxPicks, DropWrongCorrection
VARIABLES committed, shown, seedLane, pending, prevLane, picksLeft
vars == <<committed, shown, seedLane, pending, prevLane, picksLeft>>

Lanes == {"coder", "bot", "group"}

Init ==
  /\ committed = "coder" /\ shown = "coder" /\ seedLane = "coder"
  /\ pending = FALSE /\ prevLane = "coder"
  /\ picksLeft = MaxPicks

PickSeeded ==
  /\ picksLeft > 0
  /\ \E target \in Lanes: target /= committed
       /\ committed' = target /\ seedLane' = target
       /\ shown' = target /\ pending' = FALSE
       /\ prevLane' = committed /\ picksLeft' = picksLeft - 1

PickUnseeded ==
  /\ picksLeft > 0
  /\ \E target \in Lanes: target /= committed
       /\ committed' = target /\ seedLane' = "none"
       /\ shown' = "coder" /\ pending' = TRUE
       /\ prevLane' = committed /\ picksLeft' = picksLeft - 1

\* The session.list row lands and the effect-side sync runs: the surface
\* corrects to the committed lane and the read closes.
RowLands ==
  /\ pending
  /\ shown' = IF DropWrongCorrection THEN prevLane ELSE committed
  /\ pending' = FALSE
  /\ UNCHANGED <<committed, seedLane, prevLane, picksLeft>>

Next ==
  \/ PickSeeded
  \/ PickUnseeded
  \/ RowLands

Spec == Init /\ [][Next]_vars /\ WF_vars(RowLands)

TypeOK ==
  /\ committed \in Lanes /\ shown \in Lanes \union {"none"}
  /\ seedLane \in Lanes \union {"none"}
  /\ pending \in BOOLEAN /\ prevLane \in Lanes
  /\ picksLeft \in 0..MaxPicks

\* P1: at every stable frame the shown lane is the committed selection.
StableMatches == pending = FALSE => shown = committed
====

---- MODULE BootRestore ----
EXTENDS Naturals
\* Boot-restore three-source decision (W285/W286), modeled on the pure
\* decision `bootRestoreAction` in apps/desktop/src/lib/bot-lane-open.ts
\* and its 500ms tick in apps/desktop/src/app.tsx. Scope is deliberately
\* the decision face only: no daemon turns, no RPC/DOM payloads.
\*
\* Each source (workbench meta table, bot roster, group roster) is a
\* three-valued knowledge state, because that is what the caller can
\* actually produce: NotRead (no successful read yet), Absent (read, id
\* not held), Owns (read, id held). Knowledge is monotone within one
\* effect generation: a source only leaves NotRead once, to Absent or
\* Owns. "Owns" therefore already implies "loaded" everywhere below.
CONSTANTS MaxTicks, AllowFailures, ClearOnPartial, HonorsTimeout
VARIABLES persisted, srcMeta, srcBot, srcGrp, wanted, gen, screen, proc,
          botFlight, grpFlight, tickLeft, bumpsLeft, outcome, clearEvidence
vars == <<persisted, srcMeta, srcBot, srcGrp, wanted, gen, screen, proc,
           botFlight, grpFlight, tickLeft, bumpsLeft, outcome, clearEvidence>>

SrcStates == {"NotRead", "Absent", "Owns"}
Actions == {"restore", "restore-bot", "restore-group", "clear", "wait"}

\* The decision, branch for branch in the code's order. ClearOnPartial
\* models the pre-W286 two-source rule (meta + bot only) and exists only
\* so the unsafe configuration can pin the historical false-clear.
DecideAction ==
  IF srcMeta = "Owns" THEN "restore"
  ELSE IF srcMeta = "NotRead" THEN "wait"
  ELSE IF srcBot = "Owns" THEN "restore-bot"
  ELSE IF srcGrp = "Owns" THEN "restore-group"
  ELSE IF srcBot = "Absent" /\ (srcGrp = "Absent" \/ ClearOnPartial) THEN "clear"
  ELSE "wait"

Init ==
  /\ persisted \in {"Present", "Absent"}
  /\ srcMeta \in SrcStates /\ srcBot \in SrcStates /\ srcGrp \in SrcStates
  /\ screen \in {"None", "Some"}
  /\ wanted = (persisted = "Present" /\ screen = "None")
  /\ proc = IF persisted = "Present" /\ screen = "None" THEN "Running" ELSE "Stopped"
  /\ gen \in {0, 1}
  /\ botFlight = 0 /\ grpFlight = 0
  /\ tickLeft = MaxTicks
  /\ bumpsLeft = 1
  /\ outcome = "None"
  /\ clearEvidence = "NoClear"

\* One 500ms tick. A user selection stops the loop without clearing
\* (pre-emption is not evidence of deletion); a terminal action opens
\* or forgets and stops; "wait" issues at most one lane read per lane
\* (only once the meta table has answered) and counts toward the 30s
\* timeout after which the loop simply stops undecided.
BootTick ==
  /\ proc = "Running" /\ wanted
  /\ LET a == DecideAction IN
     IF screen = "Some"
       THEN /\ proc' = "Stopped" /\ tickLeft' = IF tickLeft > 0 THEN tickLeft - 1 ELSE 0
            /\ UNCHANGED <<persisted, srcMeta, srcBot, srcGrp, wanted, gen, screen,
                           botFlight, grpFlight, bumpsLeft, outcome, clearEvidence>>
       ELSE IF a \in {"restore", "restore-bot", "restore-group"}
         THEN /\ proc' = "Stopped" /\ screen' = "Some" /\ outcome' = a
              /\ tickLeft' = IF tickLeft > 0 THEN tickLeft - 1 ELSE 0
              /\ UNCHANGED <<persisted, srcMeta, srcBot, srcGrp, wanted, gen,
                             botFlight, grpFlight, bumpsLeft, clearEvidence>>
         ELSE IF a = "clear"
           THEN /\ persisted' = "Absent" /\ proc' = "Stopped" /\ outcome' = "clear"
                /\ clearEvidence' = <<srcMeta, srcBot, srcGrp>>
                /\ tickLeft' = IF tickLeft > 0 THEN tickLeft - 1 ELSE 0
                /\ UNCHANGED <<screen, srcMeta, srcBot, srcGrp, wanted, gen,
                               botFlight, grpFlight, bumpsLeft>>
           ELSE /\ botFlight' = IF srcMeta /= "NotRead" /\ srcBot = "NotRead" /\ botFlight = 0
                                   THEN gen + 1 ELSE botFlight
                /\ grpFlight' = IF srcMeta /= "NotRead" /\ srcGrp = "NotRead" /\ grpFlight = 0
                                   THEN gen + 1 ELSE grpFlight
                /\ tickLeft' = IF tickLeft > 0 THEN tickLeft - 1 ELSE 0
                /\ proc' = IF HonorsTimeout /\ tickLeft <= 1 THEN "Stopped" ELSE "Running"
                /\ UNCHANGED <<persisted, srcMeta, srcBot, srcGrp, wanted, gen,
                               screen, bumpsLeft, outcome, clearEvidence>>

\* The meta table is app-level polling: it can answer any time, even
\* after the boot loop stopped. A failed poll changes nothing.
LoadMetaOK ==
  /\ srcMeta = "NotRead"
  /\ \E v \in {"Absent", "Owns"}: srcMeta' = v
  /\ UNCHANGED <<persisted, srcBot, srcGrp, wanted, gen, screen, proc,
                 botFlight, grpFlight, tickLeft, bumpsLeft, outcome, clearEvidence>>
LoadMetaFail ==
  /\ AllowFailures /\ srcMeta = "NotRead"
  /\ UNCHANGED vars

\* Lane reads are effect-scoped: a completion landing after cleanup
\* (stopped=true in the closure) is discarded, so knowledge only moves
\* while the loop runs. Flights carry the issuing generation;
\* completions from an older generation are stale and dropped.
LoadBotOK ==
  /\ proc = "Running" /\ botFlight = gen + 1 /\ srcBot = "NotRead"
  /\ \E v \in {"Absent", "Owns"}: srcBot' = v
  /\ botFlight' = 0
  /\ UNCHANGED <<persisted, srcMeta, srcGrp, wanted, gen, screen, proc,
                 grpFlight, tickLeft, bumpsLeft, outcome, clearEvidence>>
LoadBotFail ==
  /\ AllowFailures /\ proc = "Running" /\ botFlight = gen + 1 /\ srcBot = "NotRead"
  /\ botFlight' = 0
  /\ UNCHANGED <<persisted, srcMeta, srcBot, srcGrp, wanted, gen, screen, proc,
                 grpFlight, tickLeft, bumpsLeft, outcome, clearEvidence>>
LoadBotStale ==
  /\ botFlight /= 0 /\ botFlight /= gen + 1 /\ botFlight' = 0
  /\ UNCHANGED <<persisted, srcMeta, srcBot, srcGrp, wanted, gen, screen, proc,
                 grpFlight, tickLeft, bumpsLeft, outcome, clearEvidence>>
LoadGrpOK ==
  /\ proc = "Running" /\ grpFlight = gen + 1 /\ srcGrp = "NotRead"
  /\ \E v \in {"Absent", "Owns"}: srcGrp' = v
  /\ grpFlight' = 0
  /\ UNCHANGED <<persisted, srcMeta, srcBot, wanted, gen, screen, proc,
                 botFlight, tickLeft, bumpsLeft, outcome, clearEvidence>>
LoadGrpFail ==
  /\ AllowFailures /\ proc = "Running" /\ grpFlight = gen + 1 /\ srcGrp = "NotRead"
  /\ grpFlight' = 0
  /\ UNCHANGED <<persisted, srcMeta, srcBot, srcGrp, wanted, gen, screen, proc,
                 botFlight, tickLeft, bumpsLeft, outcome, clearEvidence>>
LoadGrpStale ==
  /\ grpFlight /= 0 /\ grpFlight /= gen + 1 /\ grpFlight' = 0
  /\ UNCHANGED <<persisted, srcMeta, srcBot, srcGrp, wanted, gen, screen, proc,
                 botFlight, tickLeft, bumpsLeft, outcome, clearEvidence>>

\* The user (or a faster boot path) selects a session mid-wait.
ScreenPick ==
  /\ screen = "None" /\ screen' = "Some"
  /\ UNCHANGED <<persisted, srcMeta, srcBot, srcGrp, wanted, gen, proc,
                 botFlight, grpFlight, tickLeft, bumpsLeft, outcome, clearEvidence>>

\* The effect re-runs (rpc/status change): a fresh closure — knowledge
\* and tick budget reset, wanted recomputed from the persisted id and
\* the live selection. Bounded to one bump per boot window: the real
\* window is the 30s timeout, inside which re-runs are finite; the
\* decision does not depend on the bound's exact value.
GenBump ==
  /\ bumpsLeft > 0 /\ proc = "Running"
  /\ gen' = 1 - gen /\ bumpsLeft' = bumpsLeft - 1
  /\ srcMeta' = "NotRead" /\ srcBot' = "NotRead" /\ srcGrp' = "NotRead"
  /\ wanted' = (persisted = "Present" /\ screen = "None")
  /\ proc' = IF persisted = "Present" /\ screen = "None" THEN "Running" ELSE "Stopped"
  /\ tickLeft' = MaxTicks
  /\ UNCHANGED <<persisted, screen, botFlight, grpFlight, outcome, clearEvidence>>

Next ==
  \/ BootTick
  \/ LoadMetaOK \/ LoadMetaFail
  \/ LoadBotOK \/ LoadBotFail \/ LoadBotStale
  \/ LoadGrpOK \/ LoadGrpFail \/ LoadGrpStale
  \/ ScreenPick
  \/ GenBump

Spec == Init /\ [][Next]_vars
        /\ WF_vars(BootTick)
        /\ WF_vars(LoadMetaOK)
        /\ WF_vars(LoadBotOK) /\ WF_vars(LoadBotStale)
        /\ WF_vars(LoadGrpOK) /\ WF_vars(LoadGrpStale)

TypeOK ==
  /\ persisted \in {"Present", "Absent"}
  /\ srcMeta \in SrcStates /\ srcBot \in SrcStates /\ srcGrp \in SrcStates
  /\ screen \in {"None", "Some"} /\ proc \in {"Running", "Stopped"}
  /\ gen \in {0, 1} /\ botFlight \in {0, 1, 2} /\ grpFlight \in {0, 1, 2}
  /\ tickLeft \in 0..MaxTicks /\ bumpsLeft \in {0, 1}
  /\ outcome \in Actions \union {"None"}
  /\ clearEvidence = "NoClear" \/ clearEvidence \in (SrcStates \X SrcStates \X SrcStates)

\* P1: forgetting the persisted id only ever happens on the tick where
\* all three sources have read and none owns it (evidence latched then).
ClearSafe == outcome /= "clear" \/ clearEvidence = <<"Absent", "Absent", "Absent">>

\* P4 (safety side): once the id is forgotten (or was never there), no
\* source state can resurrect a restore from it.
NoResurrect ==
  persisted = "Absent" => outcome \notin {"restore", "restore-bot", "restore-group"}

\* P3: the boot loop always concludes — a decision, a user pre-emption,
\* or the timeout stopping the loop undecided (Terminated, checked in
\* every configuration). The stricter decision-or-pre-emption form
\* additionally needs reads that eventually succeed and no timeout
\* cutoff (BootRestore_Live.cfg): under fairness alone a bounded
\* timeout can expire while a lane read is still in flight — the real
\* 30s bound behaves exactly that way, and forgetting nothing then is
\* the safe direction. It only applies when the boot effect actually
\* armed at launch (a persisted id and no selection yet) — with
\* nothing persisted there is nothing to decide.
Terminated == <>(outcome /= "None" \/ proc = "Stopped")
DecisionOrPreempted ==
  (persisted = "Present" /\ screen = "None") => <>(outcome /= "None" \/ screen = "Some")
====

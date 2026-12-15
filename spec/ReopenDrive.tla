---- MODULE ReopenDrive ----
EXTENDS Naturals
\* Session reopen scheduler + turn lifecycle (W310). Two faces share one
\* state space because the properties join them:
\*
\* 1. The reopen decision, mirroring the pure `reopenStep` in
\*    apps/desktop/src/lib/session-reopen.ts: a run identified by its
\*    generation (`runGen`) against the current generation (`gen`) and
\*    the screen's want (`wanted`), issuing bounded attempts
\*    (`attemptsMade`) whose settlements (`outcome`) drive the next step.
\*    Attempts settle asynchronously — a newer intent can supersede a
\*    run while its attempt is in flight, and that stale settlement is
\*    dropped by generation tag, never written into the new run.
\*
\* 2. One session's turn lifecycle against the journal tail: `turn`
\*    (runtime) x `tail` (last journal entry kind) x `proc` (daemon
\*    process). KillProc is the process dying; MsgEnd is the assistant
\*    stream ending (final or tool-start); NextPrompt is the next user
\*    prompt. A turn killed mid-stream latches `interrupted` until the
\*    restore path appends the synthetic aborted completions
\*    (`SynthAbort`, cf. session-context.ts dangling-tool-call handling)
\*    — only then may a new prompt stream. `SkipSynth` exists solely so
\*    the unsafe configuration can pin that guard's removal.
CONSTANTS MaxAttempts, SkipSynth
VARIABLES gen, runGen, wanted, attemptsMade, outcome, stepNext, active,
          flightGen, mustAbandon, bumpsLeft,
          turn, tail, proc, promptGen, interrupted, abortedSynth
vars == <<gen, runGen, wanted, attemptsMade, outcome, stepNext, active,
           flightGen, mustAbandon, bumpsLeft,
           turn, tail, proc, promptGen, interrupted, abortedSynth>>

TurnStates == {"Idle", "Streaming", "Done"}
TailStates == {"User", "AsstFinal", "ToolStarted"}
ProcStates == {"Alive", "Dead"}
StepValues == {"attempt", "wait", "opened", "cancelled", "superseded", "failed", "exhausted"}
OutcomeValues == {"none", "opened", "transient", "superseded", "failed"}

\* `reopenStep`, branch for branch (outcome "none" is the code's null:
\* pre-attempt, and again after a backoff wait).
DecideStep ==
  LET wantedNow == (runGen = gen /\ wanted) IN
  IF outcome \in {"opened", "superseded", "failed"} THEN outcome
  ELSE IF outcome = "transient"
    THEN IF attemptsMade >= MaxAttempts THEN "exhausted" ELSE "wait"
  ELSE IF attemptsMade >= MaxAttempts THEN "exhausted"
  ELSE IF ~wantedNow THEN "cancelled"
  ELSE "attempt"

Init ==
  /\ gen \in {0, 1} /\ runGen = gen
  /\ wanted \in BOOLEAN
  /\ attemptsMade = 0 /\ outcome = "none" /\ stepNext = "none"
  /\ active = TRUE /\ flightGen = 0 /\ mustAbandon = FALSE
  /\ bumpsLeft = 1
  /\ turn = "Idle" /\ tail = "User" /\ proc = "Alive"
  /\ promptGen = 0 /\ interrupted = FALSE /\ abortedSynth = FALSE

\* The driver tick: reads DecideStep and performs only that step's
\* effect (issue, backoff-elapsed, give up visibly, or settle).
Step ==
  /\ active /\ flightGen = 0
  /\ LET s == DecideStep IN
     IF s = "attempt"
       THEN /\ stepNext' = "attempt" /\ attemptsMade' = attemptsMade + 1
            /\ flightGen' = gen + 1
            /\ UNCHANGED <<gen, runGen, wanted, outcome, active, mustAbandon,
                           bumpsLeft, turn, tail, proc, promptGen, interrupted, abortedSynth>>
       ELSE IF s = "wait"
         THEN /\ stepNext' = "wait" /\ outcome' = "none"
              /\ UNCHANGED <<gen, runGen, wanted, attemptsMade, active, flightGen,
                             mustAbandon, bumpsLeft, turn, tail, proc, promptGen,
                             interrupted, abortedSynth>>
         ELSE IF s = "exhausted"
           THEN /\ stepNext' = "exhausted" /\ active' = FALSE
                /\ mustAbandon' = (runGen = gen /\ wanted)
                /\ UNCHANGED <<gen, runGen, wanted, attemptsMade, outcome, flightGen,
                               bumpsLeft, turn, tail, proc, promptGen, interrupted, abortedSynth>>
           ELSE /\ stepNext' = s /\ active' = FALSE
                /\ UNCHANGED <<gen, runGen, wanted, attemptsMade, outcome, flightGen,
                               mustAbandon, bumpsLeft, turn, tail, proc, promptGen,
                               interrupted, abortedSynth>>

\* An issued attempt settles exactly once. A stale-generation settlement
\* is discarded (the old closure sees itself stopped), leaving the new
\* run's outcome untouched.
AttemptSettle ==
  /\ flightGen /= 0
  /\ IF flightGen = gen + 1
       THEN /\ \E o \in {"opened", "transient", "superseded", "failed"}: outcome' = o
            /\ flightGen' = 0
            /\ UNCHANGED <<gen, runGen, wanted, attemptsMade, stepNext, active,
                           mustAbandon, bumpsLeft, turn, tail, proc, promptGen,
                           interrupted, abortedSynth>>
       ELSE /\ flightGen' = 0
            /\ UNCHANGED <<gen, runGen, wanted, attemptsMade, outcome, stepNext, active,
                           mustAbandon, bumpsLeft, turn, tail, proc, promptGen,
                           interrupted, abortedSynth>>

\* A newer open intent supersedes the run: fresh generation, fresh
\* budget. Never mid-stream in this abstraction — superseding the
\* screen is `wanted`, and a live turn keeps its prompt generation
\* until it ends (see SingleLiveTurn).
NewIntent ==
  /\ bumpsLeft > 0 /\ turn /= "Streaming"
  /\ gen' = 1 - gen /\ runGen' = 1 - gen
  /\ attemptsMade' = 0 /\ outcome' = "none" /\ stepNext' = "none"
  /\ active' = TRUE /\ mustAbandon' = FALSE
  /\ bumpsLeft' = bumpsLeft - 1
  /\ UNCHANGED <<wanted, flightGen, turn, tail, proc, promptGen, interrupted, abortedSynth>>

UserLeave ==
  /\ wanted /\ wanted' = FALSE
  /\ UNCHANGED <<gen, runGen, attemptsMade, outcome, stepNext, active, flightGen,
                 mustAbandon, bumpsLeft, turn, tail, proc, promptGen, interrupted, abortedSynth>>
UserReturn ==
  /\ ~wanted /\ wanted' = TRUE
  /\ UNCHANGED <<gen, runGen, attemptsMade, outcome, stepNext, active, flightGen,
                 mustAbandon, bumpsLeft, turn, tail, proc, promptGen, interrupted, abortedSynth>>

\* The daemon process dies. A streaming runtime turn dies with it and
\* latches `interrupted` (the journal still shows the stream open);
\* anything already finished stays finished.
KillProc ==
  /\ proc = "Alive" /\ proc' = "Dead"
  /\ IF turn = "Streaming"
       THEN /\ turn' = "Idle" /\ interrupted' = TRUE /\ abortedSynth' = FALSE
       ELSE UNCHANGED <<turn, interrupted, abortedSynth>>
  /\ UNCHANGED <<gen, runGen, wanted, attemptsMade, outcome, stepNext, active,
                 flightGen, mustAbandon, bumpsLeft, tail, promptGen>>
ReviveProc ==
  /\ proc = "Dead" /\ proc' = "Alive"
  /\ UNCHANGED <<gen, runGen, wanted, attemptsMade, outcome, stepNext, active,
                 flightGen, mustAbandon, bumpsLeft, turn, tail, promptGen,
                 interrupted, abortedSynth>>

\* Restore appends the synthetic aborted completions for the killed
\* stream. Only after that may the next prompt stream again.
SynthAbort ==
  /\ interrupted /\ proc = "Alive"
  /\ abortedSynth' = TRUE /\ interrupted' = FALSE
  /\ UNCHANGED <<gen, runGen, wanted, attemptsMade, outcome, stepNext, active,
                 flightGen, mustAbandon, bumpsLeft, turn, tail, proc, promptGen>>
NextPrompt ==
  /\ proc = "Alive" /\ turn /= "Streaming" /\ (SkipSynth \/ ~interrupted)
  /\ turn' = "Streaming" /\ tail' = "User" /\ promptGen' = gen
  /\ UNCHANGED <<gen, runGen, wanted, attemptsMade, outcome, stepNext, active,
                 flightGen, mustAbandon, bumpsLeft, proc, interrupted, abortedSynth>>
MsgEndComplete ==
  /\ turn = "Streaming" /\ proc = "Alive"
  /\ turn' = "Done" /\ tail' = "AsstFinal" /\ abortedSynth' = FALSE
  /\ UNCHANGED <<gen, runGen, wanted, attemptsMade, outcome, stepNext, active,
                 flightGen, mustAbandon, bumpsLeft, proc, promptGen, interrupted>>
MsgEndToolStart ==
  /\ turn = "Streaming" /\ proc = "Alive" /\ tail' = "ToolStarted"
  /\ UNCHANGED <<gen, runGen, wanted, attemptsMade, outcome, stepNext, active,
                 flightGen, mustAbandon, bumpsLeft, turn, proc, promptGen,
                 interrupted, abortedSynth>>

Next ==
  \/ Step \/ AttemptSettle
  \/ NewIntent \/ UserLeave \/ UserReturn
  \/ KillProc \/ ReviveProc \/ SynthAbort \/ NextPrompt
  \/ MsgEndComplete \/ MsgEndToolStart

Spec == Init /\ [][Next]_vars /\ WF_vars(Step) /\ WF_vars(AttemptSettle)

TypeOK ==
  /\ gen \in {0, 1} /\ runGen \in {0, 1} /\ wanted \in BOOLEAN
  /\ attemptsMade \in 0..MaxAttempts
  /\ outcome \in OutcomeValues /\ stepNext \in StepValues \union {"none"}
  /\ active \in BOOLEAN /\ flightGen \in {0, 1, 2} /\ mustAbandon \in BOOLEAN
  /\ bumpsLeft \in {0, 1}
  /\ turn \in TurnStates /\ tail \in TailStates /\ proc \in ProcStates
  /\ promptGen \in {0, 1} /\ interrupted \in BOOLEAN /\ abortedSynth \in BOOLEAN

\* P2: at most one live turn per session, and only the current
\* generation's prompt on a live process can be streaming.
SingleLiveTurn ==
  turn = "Streaming" => proc = "Alive" /\ promptGen = gen /\ ~interrupted

\* P5: a completed turn is never rolled back — AsstFinal tail and Done
\* turn are the same fact, and no kill path separates them.
CompletionNotRolledBack ==
  (tail = "AsstFinal" => turn = "Done") /\ (turn = "Done" => tail = "AsstFinal")

\* P6: a killed stream must be synthetic-aborted (interruption
\* resolved) before any new prompt can stream.
SynthBeforeStream == ~(interrupted /\ turn = "Streaming")

\* Scheduler shape: at most one current-generation attempt in flight,
\* attempts never exceed the cap, exhaustion only at the cap.
SingleFlight == flightGen = gen + 1 => stepNext = "attempt"
AttemptsBound == attemptsMade <= MaxAttempts
ExhaustedAtCap == stepNext = "exhausted" => attemptsMade >= MaxAttempts
====

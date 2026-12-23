---- MODULE Edit ----
EXTENDS Integers, Sequences, FiniteSets
CONSTANT Mutant
VARIABLE s

Finished == s.phase = "done"
Result(v) == [phase |-> "done", vector |-> v]

\* A candidate replaces a single digit in each file. Value 2 exceeds the one-bit field.
Original == <<"prefix",0,"suffix">>
Replace(id) ==
    LET endOfRange == IF Mutant = "Outside" THEN 3 ELSE 2
    IN <<Original[1], id>> \o SubSeq(Original,endOfRange+1,3)
Preserved(file) == Len(file) = 3 /\ file[1] = Original[1] /\ file[3] = Original[3]
Init == s = [phase |-> "start"]
Prepare ==
    /\ s.phase = "start"
    /\ \E first \in {1,2}, checked \in BOOLEAN:
        s' = [phase |-> "ready", first |-> first, checked |-> checked, revision |-> 0,
              base |-> 0, left |-> Original, right |-> Original]
ReadOnly ==
    /\ s.phase = "start"
    /\ LET value == IF Mutant = "Locked" THEN 1 ELSE 0
       IN s' = Result([locked |-> TRUE, left |-> value, right |-> value, error |-> "read-only"])
Decision(id,checked) ==
    IF s.revision # s.base /\ Mutant # "Stale" THEN "stale-candidate"
    ELSE IF checked /\ id=2 /\ Mutant # "Checked" THEN "validation-required"
    ELSE "ok"
Apply ==
    /\ s.phase = "ready"
    /\ LET error == Decision(s.first,s.checked)
           ok == error = "ok"
       IN s' = [phase |-> IF ok THEN "applied" ELSE "rejected", first |-> s.first,
                checked |-> s.checked, revision |-> IF ok THEN 1 ELSE 0, base |-> s.base,
                left |-> IF ok THEN Replace(s.first) ELSE s.left, error |-> error,
                right |-> IF ok /\ Mutant # "Atomic" THEN Replace(s.first) ELSE s.right]
ApplyOther ==
    /\ s.phase \in {"applied","rejected"}
    /\ \E checked \in BOOLEAN:
        LET id == 3-s.first
            error == Decision(id,checked)
            left == IF error = "ok" THEN Replace(id) ELSE s.left
            right == IF error = "ok" THEN Replace(id) ELSE s.right
        IN s' = Result([locked |-> FALSE, first |-> s.first, checked |-> s.checked,
                        otherChecked |-> checked, initial |-> s.error, error |-> error,
                        left |-> left[2], right |-> right[2],
                        preserved |-> Preserved(left) /\ Preserved(right)])
V == s.vector

Done == Finished /\ UNCHANGED s
Next == Prepare \/ ReadOnly \/ Apply \/ ApplyOther \/ Done

Stale == Finished /\ ~V.locked /\ V.initial="ok" =>
    V.error = "stale-candidate" /\ V.left = V.first
Atomic == IF Finished THEN V.left = V.right
    ELSE s.phase \in {"applied","rejected"} => s.left = s.right
Locked == Finished /\ V.locked => V.left = 0 /\ V.right = 0
Checked == Finished /\ ~V.locked =>
    /\ (V.checked /\ V.initial="ok" => V.first=1)
    /\ (V.otherChecked /\ V.error="ok" => V.first=2)
Outside == Finished /\ ~V.locked => V.preserved
====

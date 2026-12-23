---- MODULE Project ----
EXTENDS Integers, Sequences, FiniteSets
CONSTANT Mutant
VARIABLE s

Finished == s.phase = "done"
Result(v) == [phase |-> "done", vector |-> v]

\* Three calls. Decimal trace digits: analyze 1, unknown 2, reopen same 3, change address 4.
Init == s = [phase |-> "start"]
Open ==
    /\ s.phase = "start"
    /\ s' = [phase |-> "open", address |-> 0, original |-> 0, cache |-> -1,
             trace |-> 0, last |-> 0, result |-> -1, reused |-> FALSE, error |-> ""]
Ready == s.phase = "open" /\ s.trace < 100
Analyze ==
    /\ Ready
    /\ LET address == IF s.cache = -1 THEN s.address ELSE s.cache
       IN s' = [s EXCEPT !.cache = address, !.last = 1, !.trace = @*10+1,
                        !.result = address, !.error = ""]
Unknown ==
    /\ Ready
    /\ s' = [s EXCEPT !.last = 2, !.trace = @*10+2,
                      !.error = IF Mutant = "InputError" THEN "" ELSE "unknown-configuration"]
OpenWithCache ==
    /\ Ready
    /\ \E digit \in {3,4}:
        LET address == IF digit=3 THEN s.address ELSE 4-s.address
        IN s' = [s EXCEPT !.address = address, !.last = digit, !.trace = @*10+digit,
                          !.original = IF Mutant = "Snapshot" THEN address ELSE @,
                          !.reused = address = s.address /\ Mutant # "Reuse",
                          !.cache = IF Mutant = "Fresh" THEN @ ELSE -1]
Finish ==
    /\ s.phase = "open" /\ s.trace >= 100
    /\ s' = Result([trace |-> s.trace, address |-> s.address, original |-> s.original,
                    result |-> s.result, reused |-> s.reused, error |-> s.error])

Done == Finished /\ UNCHANGED s
Next == Open \/ Analyze \/ Unknown \/ OpenWithCache \/ Finish \/ Done

Snapshot == s.phase = "open" => s.original = 0
Fresh == s.phase = "open" /\ s.last = 1 => s.result = s.address
Reuse == s.phase = "open" /\ s.last \in {3,4} => s.reused = (s.last = 3)
InputError == s.phase = "open" /\ s.last = 2 => s.error = "unknown-configuration"
====

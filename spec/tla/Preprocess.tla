---- MODULE Preprocess ----
EXTENDS Integers, Sequences, FiniteSets
CONSTANT Mutant
VARIABLE s

Finished == s.phase = "done"
Result(v) == [phase |-> "done", vector |-> v]

Init == s = [phase |-> "start"]
\* a includes b. Either b contains Q, or b includes a again.
Include ==
    /\ s.phase = "start"
    /\ \E cycle \in BOOLEAN, limit \in 0..3:
        s' = [phase |-> "include", cycle |-> cycle, limit |-> limit, depth |-> 0]
NeedsFile == s.cycle \/ s.depth = 0
Descend ==
    /\ s.phase = "include" /\ NeedsFile
    /\ s.depth < s.limit + (IF Mutant = "DepthBound" THEN 1 ELSE 0)
    /\ s' = [s EXCEPT !.depth = @+1]
Return ==
    /\ s.phase = "include" /\ (~NeedsFile \/ s.depth >= s.limit)
    /\ s' = Result([kind |-> "include", cycle |-> s.cycle, limit |-> s.limit,
                    rejected |-> NeedsFile /\ Mutant # "CycleRejected",
                    separators |-> s.depth + IF NeedsFile THEN 1 ELSE 0])
\* The parent remains on the stack until the inner endif.
Ifdef ==
    /\ s.phase = "start"
    /\ \E p,a,b \in BOOLEAN:
        s' = [phase |-> "first", parent |-> p, a |-> a, b |-> b, taken |-> a,
              output |-> IF (p \/ Mutant = "ActiveParent") /\ a THEN "X" ELSE ""]
Elsif ==
    /\ s.phase = "first"
    /\ s' = [s EXCEPT !.phase = "second", !.taken = s.taken \/ s.b,
              !.output = IF s.parent /\ (~s.taken \/ Mutant = "OneBranch") /\ s.b
                         THEN (IF @ = "" THEN "Y" ELSE "XY") ELSE @]
Else ==
    /\ s.phase = "second"
    /\ s' = [s EXCEPT !.phase = "last", !.taken = TRUE,
              !.output = IF s.parent /\ ~s.taken THEN "Z" ELSE @]
Endif == s.phase = "last" /\ s' = [s EXCEPT !.phase = "pop"]
Close ==
    /\ s.phase = "pop"
    /\ s' = Result([kind |-> "branch", p |-> s.parent, a |-> s.a, b |-> s.b,
                    output |-> s.output])
\* a<%%>bc emits a, one generated space, and bc.
Process ==
    /\ s.phase = "start"
    /\ \E n \in 1..5:
        s' = [phase |-> "emit", limit |-> n, left |-> n, segments |-> <<>>,
              length |-> 0, perl |-> Mutant # "PerlIncomplete"]
Width == <<1,1,2>>[Len(s.segments)+1]
Fits == Len(s.segments) < 3 /\ (Width <= s.left \/ Mutant = "Budget")
AppendChunk ==
    /\ s.phase = "emit" /\ Fits
    /\ LET start == IF Mutant = "OrderedOrigins" THEN 0 ELSE s.length
       IN s' = [s EXCEPT !.segments = Append(@, [lo |-> start, hi |-> s.length+Width]),
                        !.left = @-Width, !.length = @+Width]
Finish ==
    /\ s.phase = "emit" /\ ~Fits
    /\ s' = Result([kind |-> "perl", limit |-> s.limit, length |-> s.length,
                    count |-> Len(s.segments), complete |-> ~s.perl /\ Len(s.segments) = 3])

Done == Finished /\ UNCHANGED s
Next == Include \/ Descend \/ Return \/ Ifdef \/ Elsif \/ Else \/ Endif \/ Close \/ Process \/ AppendChunk \/ Finish \/ Done

DepthBound == s.phase = "include" => s.depth <= s.limit
CycleRejected == Finished /\ s.vector.kind = "include" => s.vector.rejected = (s.vector.cycle \/ s.vector.limit = 0)
OneBranch == s.phase \in {"first","second","last"} => s.output \in {"","X","Y","Z"}
ActiveParent == s.phase \in {"first","second","last"} => (s.output # "" => s.parent)
Budget == s.phase = "emit" => s.left >= 0
OrderedOrigins == s.phase = "emit" =>
    \A i \in DOMAIN s.segments:
        /\ s.segments[i].lo = (IF i = 1 THEN 0 ELSE s.segments[i-1].hi)
        /\ s.segments[i].hi > s.segments[i].lo
PerlIncomplete == Finished /\ s.vector.kind = "perl" => ~s.vector.complete
====

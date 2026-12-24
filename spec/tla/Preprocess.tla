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
Supplied(n) == [width |-> n, generated |-> FALSE]
Generated(n) == [width |-> n, generated |-> TRUE]
Emit(kind, n, r, pieces) ==
    [phase |-> "emit", kind |-> kind, limit |-> n, left |-> n, repeated |-> r, unused |-> r,
     pieces |-> pieces, segments |-> <<>>, length |-> 0, perl |-> Mutant # "PerlIncomplete"]
\* a<%%>bc emits a, one generated space, and bc.
Process ==
    /\ s.phase = "start"
    /\ \E n \in 1..5: s' = Emit("perl", n, n, <<Supplied(1), Generated(1), Supplied(2)>>)
\* M expands to two characters, so a`M`M c emits a, two generated pairs, and " c".
Expand ==
    /\ s.phase = "start"
    /\ \E n \in 1..7, r \in 1..5:
        s' = Emit("macro", n, r, <<Supplied(1), Generated(2), Generated(2), Supplied(2)>>)
Piece == s.pieces[Len(s.segments)+1]
Width == Piece.width
Fits ==
    /\ Len(s.segments) < Len(s.pieces)
    /\ Width <= s.left \/ Mutant = "Budget"
    /\ ~Piece.generated \/ Width <= s.unused \/ Mutant = "Repeated"
AppendChunk ==
    /\ s.phase = "emit" /\ Fits
    /\ LET start == IF Mutant = "OrderedOrigins" THEN 0 ELSE s.length
       IN s' = [s EXCEPT !.segments = Append(@, [lo |-> start, hi |-> s.length+Width]),
                        !.left = @-Width, !.length = @+Width,
                        !.unused = @ - IF Piece.generated THEN Width ELSE 0]
Finish ==
    /\ s.phase = "emit" /\ ~Fits
    /\ s' = Result(
        IF s.kind = "perl"
        THEN [kind |-> "perl", limit |-> s.limit, length |-> s.length,
              count |-> Len(s.segments), complete |-> ~s.perl /\ Len(s.segments) = 3]
        ELSE [kind |-> "macro", limit |-> s.limit, repeated |-> s.repeated, length |-> s.length,
              count |-> Len(s.segments)])

Done == Finished /\ UNCHANGED s
Next == Include \/ Descend \/ Return \/ Ifdef \/ Elsif \/ Else \/ Endif \/ Close \/ Process \/ Expand \/ AppendChunk \/ Finish \/ Done

DepthBound == s.phase = "include" => s.depth <= s.limit
CycleRejected == Finished /\ s.vector.kind = "include" => s.vector.rejected = (s.vector.cycle \/ s.vector.limit = 0)
OneBranch == s.phase \in {"first","second","last"} => s.output \in {"","X","Y","Z"}
ActiveParent == s.phase \in {"first","second","last"} => (s.output # "" => s.parent)
Budget == s.phase = "emit" => s.left >= 0
Repeated == s.phase = "emit" => s.unused >= 0
OrderedOrigins == s.phase = "emit" =>
    \A i \in DOMAIN s.segments:
        /\ s.segments[i].lo = (IF i = 1 THEN 0 ELSE s.segments[i-1].hi)
        /\ s.segments[i].hi > s.segments[i].lo
PerlIncomplete == Finished /\ s.vector.kind = "perl" => ~s.vector.complete
====

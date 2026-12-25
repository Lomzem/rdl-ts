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
\* The work limit follows the supplied text and the limit for repeated characters. A command, a text, an
\* include, a link of a chain and an error have a fixed cost. A character costs one, or 1/16 in a skipped branch.
Reads == 8
Command == 8
Text == 16
Included == 100
Link == 1
Reported == 100
\* Mk+1 expands to `Mk`Mk and M0 to nothing, so the text that is read doubles with each level but no
\* text is written. The supplied text is one call and some spaces.
Supply(pad) == 3+pad
\* The smallest limit for repeated text that permits n levels.
Enough(n) == CASE n = 0 -> 3 [] n = 1 -> 11 [] n = 2 -> 27 [] OTHER -> 61
Call ==
    /\ s.phase = "start"
    /\ \E n \in 0..3, pad \in 0..1: \E short \in {0, 1, Enough(n)-2}:
        LET r == Enough(n)-short
            repeated == IF Mutant = "ScaledWork" THEN 61 ELSE r
        IN s' = [phase |-> "read", n |-> n, r |-> r, pad |-> pad, calls |-> <<n>>,
                 work |-> Reads*(Supply(pad)+repeated) - Text - (IF pad = 0 THEN 0 ELSE 1+pad)]
\* A call reads its name, the macro body, the chain of calls and the text it produces.
Cost(n, k) == Command+3 + (IF k = 0 THEN 0 ELSE 6) + Link*(n-k+1) + Text
ReadCall ==
    /\ s.phase = "read" /\ s.calls # <<>>
    /\ s.work >= 0 \/ Mutant = "BoundedWork"
    /\ LET k == Head(s.calls)
       IN s' = [s EXCEPT !.work = @ - Cost(s.n, k),
                        !.calls = (IF k = 0 THEN <<>> ELSE <<k-1,k-1>>) \o Tail(@)]
ReadEnd ==
    /\ s.phase = "read" /\ (s.calls = <<>> \/ s.work < 0)
    /\ s' = Result([kind |-> "read", calls |-> s.n, repeated |-> s.r, pad |-> s.pad,
                    complete |-> s.work >= 0])
\* A file with n lines `include "h", where h has one skipped branch with k characters. Work is in
\* sixteenths of a character.
SkipSupply(n, k) == 13*n + 16+k
SkippedRate == IF Mutant = "SkippedWork" THEN 16 ELSE 1
SkipCost(k) ==
    16*(Command+12 + (IF Mutant = "IncludeWork" THEN 0 ELSE Included) + Link + Text + Command+8 + 1 + Command + 2)
    + SkippedRate*(1+k+1+6)
Skip ==
    /\ s.phase = "start"
    /\ \E n \in {1,12}, k \in {0,1000}, r \in {76,77}:
        s' = [phase |-> "repeat", kind |-> "skip", n |-> n, k |-> k, r |-> r, done |-> 0,
              cost |-> SkipCost(k), work |-> 16*(Reads*(SkipSupply(n,k)+r) - Text)]
\* A file with n calls `Z of an undefined macro.
ErrorCost == 16*(Command+2 + IF Mutant = "ErrorWork" THEN 0 ELSE Reported)
Undefined ==
    /\ s.phase = "start"
    /\ \E n \in 1..3, short \in 0..1:
        s' = [phase |-> "repeat", kind |-> "error", n |-> n, k |-> 0, r |-> 12*n+2-short, done |-> 0,
              cost |-> ErrorCost, work |-> 16*(Reads*(14*n+2-short) - Text)]
Repeat ==
    /\ s.phase = "repeat" /\ s.done < s.n /\ s.work >= 0
    /\ s' = [s EXCEPT !.done = @+1, !.work = @-s.cost]
RepeatEnd ==
    /\ s.phase = "repeat" /\ (s.done = s.n \/ s.work < 0)
    /\ s' = Result([kind |-> s.kind, count |-> s.n, skipped |-> s.k, repeated |-> s.r,
                    done |-> s.done, complete |-> s.work >= 0])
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
Next == Include \/ Descend \/ Return \/ Ifdef \/ Elsif \/ Else \/ Endif \/ Close \/ Process \/ Expand \/ Call \/ ReadCall \/ ReadEnd \/ Skip \/ Undefined \/ Repeat \/ RepeatEnd \/ AppendChunk \/ Finish \/ Done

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
BoundedWork == s.phase = "read" => s.work >= -Cost(3,0)-6
ScaledWork == Finished /\ s.vector.kind = "read" =>
    LET total == CASE s.vector.calls = 0 -> 44 [] s.vector.calls = 1 -> 108
                   [] s.vector.calls = 2 -> 240 [] OTHER -> 512
    IN s.vector.complete =
        (total + 2*s.vector.pad <= Reads*(Supply(s.vector.pad) + s.vector.repeated))
Skipped == Finished /\ s.vector.kind = "skip"
\* A skipped text that is read 12 times fits in a budget of 8 times the supplied text.
SkippedWork == Skipped /\ (s.vector.skipped = 1000 \/ s.vector.repeated = 77) => s.vector.complete
IncludeWork == Skipped /\ s.vector.count = 12 /\ s.vector.skipped = 0 /\ s.vector.repeated < 77
    => ~s.vector.complete
ErrorWork == Finished /\ s.vector.kind = "error" =>
    s.vector.complete = (16 + 110*s.vector.count <= Reads*(2*s.vector.count + s.vector.repeated))
PerlIncomplete == Finished /\ s.vector.kind = "perl" => ~s.vector.complete
====

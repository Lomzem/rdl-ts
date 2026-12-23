---- MODULE Syntax ----
EXTENDS Integers, Sequences, FiniteSets
CONSTANT Mutant
VARIABLE s

Finished == s.phase = "done"
Result(v) == [phase |-> "done", vector |-> v]

\* addrmap t {a=...;b=2;}; Missing operands recover at the semicolon.
Init == s = [phase |-> "start"]
Scan ==
    /\ s.phase = "start"
    /\ \E n \in 0..3, limit \in 1..3, gap \in 0..2, bad \in BOOLEAN:
        /\ bad => n = 0
        /\ s' = [phase |-> "scan", n |-> n, limit |-> limit, depth |-> 1, gap |-> gap, bad |-> bad]
Open ==
    /\ s.phase = "scan" /\ s.depth <= s.n
    /\ (s.depth < s.limit \/ Mutant = "DepthGuard")
    /\ s' = [s EXCEPT !.depth = @+1]
Stop ==
    /\ s.phase = "scan" /\ s.depth <= s.n /\ s.depth = s.limit
    /\ s' = Result([n |-> s.n, limit |-> s.limit, gap |-> s.gap, bad |-> s.bad, blocked |-> TRUE])
Recognize == s.phase = "scan" /\ s.depth > s.n /\ s' = [s EXCEPT !.phase = "item"]
Items(cursor,marked) ==
    LET second == cursor+s.gap
    IN Result([n |-> s.n, limit |-> s.limit, gap |-> s.gap, bad |-> s.bad, blocked |-> FALSE,
               firstEnd |-> cursor, recovered |-> marked,
               secondStart |-> IF Mutant = "Disjoint" THEN cursor-1 ELSE second,
               secondEnd |-> second+4, parentEnd |-> second + IF Mutant = "Nested" THEN 3 ELSE 6])
Recover ==
    /\ s.phase = "item" /\ s.bad
    /\ s' = Items(IF Mutant = "Progress" THEN 13 ELSE 14, Mutant # "Marked")
Records == s.phase = "item" /\ ~s.bad /\ s' = Items(15+2*s.n,FALSE)
V == s.vector
Parsed == Finished /\ ~V.blocked

Done == Finished /\ UNCHANGED s
Next == Scan \/ Open \/ Stop \/ Recognize \/ Recover \/ Records \/ Done

DepthGuard == s.phase \in {"scan","item"} => s.depth <= s.limit
Nested == Parsed => 11 < V.firstEnd /\ V.firstEnd <= V.parentEnd /\ V.secondEnd <= V.parentEnd
Disjoint == Parsed => V.firstEnd <= V.secondStart
Progress == Parsed /\ V.bad => V.firstEnd > 13
Marked == Parsed => V.recovered = V.bad
====

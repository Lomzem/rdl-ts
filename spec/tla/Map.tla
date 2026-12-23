---- MODULE Map ----
EXTENDS Integers, Sequences, FiniteSets
CONSTANT Mutant
VARIABLE s

Finished == s.phase = "done"
Result(v) == [phase |-> "done", vector |-> v]

\* Two 4-byte elements in each of top.a and top.copy, at the same base.
Names == <<"top.a[0]","top.a[1]","top.copy[0]","top.copy[1]">>
Init == s = [phase |-> "start"]
CreateMap ==
    /\ s.phase = "start"
    /\ \E stride \in {4,5,8}, valid \in BOOLEAN:
        s' = [phase |-> "indexed", stride |-> stride, valid |-> valid,
              complete |-> valid \/ Mutant = "Completeness",
              paths |-> [p \in 1..4 |-> Names[p]],
              parents |-> [p \in 1..4 |-> IF Mutant = "Parent" THEN "" ELSE "top"]]
Find ==
    /\ s.phase = "indexed"
    /\ \E i \in 1..4:
        LET p == IF Mutant = "Inverse" THEN 1 ELSE i
        IN s' = Result([kind |-> "find", stride |-> s.stride, valid |-> s.valid,
                        name |-> Names[i], found |-> s.paths[p], parent |-> s.parents[p],
                        address |-> ((p-1)%2)*s.stride, complete |-> s.complete])
Hits(x) ==
    LET first == IF x < 4 THEN 0 ELSE (x-4) \div s.stride + 1
        last == x \div s.stride
        indices == (first..last) \cap (0..1)
    IN IF x >= s.stride+4 THEN {}
       ELSE indices \cup (IF Mutant = "Exhaustive" THEN {} ELSE {i+2: i \in indices})
At ==
    /\ s.phase = "indexed"
    /\ \E x \in 0..13:
        LET hits == Hits(x)
        IN s' = Result([kind |-> "at", x |-> x, stride |-> s.stride, valid |-> s.valid,
                        complete |-> s.complete, a0 |-> 0 \in hits, a1 |-> 1 \in hits,
                        copy0 |-> 2 \in hits, copy1 |-> 3 \in hits])
V == s.vector
Scan(i) == (i%2)*V.stride <= V.x /\ V.x < (i%2)*V.stride+4

Done == Finished /\ UNCHANGED s
Next == CreateMap \/ Find \/ At \/ Done

Inverse == Finished /\ V.kind = "find" => V.found = V.name
Parent == Finished /\ V.kind = "find" => V.parent = "top"
Completeness == Finished => V.complete = V.valid
Exhaustive == Finished /\ V.kind = "at" =>
    \A i \in 0..3: <<V.a0,V.a1,V.copy0,V.copy1>>[i+1] = Scan(i)
====

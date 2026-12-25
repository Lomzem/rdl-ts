---- MODULE Layout ----
EXTENDS Integers, Sequences, FiniteSets
CONSTANT Mutant
VARIABLE s

Finished == s.phase = "done"
Result(v) == [phase |-> "done", vector |-> v]

Init == s = [phase |-> "start"]
\* A one-byte register precedes two 32-bit registers with 8-bit access. Another register can come
\* before both, at address 64. It has no effect, because only the previous instance counts.
Container ==
    /\ s.phase = "start"
    /\ \E mode \in {"compact","regalign","fullalign"}, cursor \in 1..9, first \in BOOLEAN:
        LET align == CASE mode = "compact" -> 1 [] mode = "fullalign" -> 8 [] OTHER -> 4
            from == IF first /\ Mutant = "Previous" THEN 65 ELSE cursor
            addr == IF Mutant = "Alignment" THEN from ELSE ((from+align-1) \div align)*align
        IN s' = Result([kind |-> "align", mode |-> mode, cursor |-> cursor, first |-> first,
                        address |-> addr])
Position ==
    /\ s.phase = "start"
    /\ \E lo \in 5..9, width \in 1..5:
        LET high == lo+width-1
        IN s' = Result([kind |-> "field", lo |-> lo, high |-> high,
                        error |-> lo \div 8 # high \div 8 /\ Mutant # "Subword"])
Memory ==
    /\ s.phase = "start"
    /\ \E base \in 0..4, stride \in 4..9:
        LET occupied == IF Mutant = "MemoryBounds" THEN 4 ELSE stride+4
        IN s' = Result([kind |-> "memory", base |-> base, stride |-> stride,
                        occupied |-> occupied, error |-> base+occupied > 12])
\* Stable order for ties. Register 3 may alias register 1.
Access == {"r","w","rw"}
Modes(b,c,alias) ==
    IF b # 0 \/ c # 0 THEN {<<"rw","rw","rw">>}
    ELSE IF alias THEN {<<"rw","rw","rw">>, <<"r","w","r">>, <<"w","r","w">>}
    ELSE {<<a,x,y>>: a,x,y \in Access}
CheckAddresses ==
    /\ s.phase = "start"
    /\ \E b,c \in {0,2,4,6,8}, alias \in BOOLEAN:
      \E sw \in Modes(b,c,alias):
        s' = [phase |-> "sweep", sw |-> sw, starts |-> <<0,b,c>>, alias |-> alias,
              queue |-> IF b<=c THEN <<1,2,3>> ELSE <<1,3,2>>, active |-> {}, pairs |-> {}]
Pair(i,j) == {i,j}
Sweep ==
    /\ s.phase = "sweep" /\ Len(s.queue)>0
    /\ LET i == Head(s.queue)
           keep == {j \in s.active: s.starts[j]+4 > s.starts[i]}
           conflicts == {j \in keep: ~(s.alias /\ Pair(i,j) = {1,3}) /\
                          (Mutant = "SweepExact" \/ {s.sw[i],s.sw[j]} # {"r","w"})}
           added == {Pair(i,j): j \in conflicts}
       IN s' = [s EXCEPT !.queue = Tail(@), !.active = keep \cup {i}, !.pairs = @ \cup added]
Report ==
    /\ s.phase = "sweep" /\ Len(s.queue) = 0
    /\ s' = Result([kind |-> "pairs", b |-> s.starts[2], c |-> s.starts[3], alias |-> s.alias,
                    sa |-> s.sw[1], sb |-> s.sw[2], sc |-> s.sw[3],
                    ab |-> {1,2} \in s.pairs, ac |-> {1,3} \in s.pairs, bc |-> {2,3} \in s.pairs])
V == s.vector
Overlap(a,b) == a < b+4 /\ b < a+4

Done == Finished /\ UNCHANGED s
Next == Container \/ Position \/ Memory \/ CheckAddresses \/ Sweep \/ Report \/ Done

Alignment == Finished /\ V.kind = "align" =>
    LET unit == CASE V.mode="compact" -> 1 [] V.mode="regalign" -> 4 [] OTHER -> 8
    IN V.address % unit = 0
Previous == Finished /\ V.kind = "align" => V.address \in V.cursor..V.cursor+7
Subword == Finished /\ V.kind = "field" => V.error = (V.lo < 8 /\ V.high >= 8)
MemoryBounds == Finished /\ V.kind = "memory" => V.error = (V.base+V.stride+4 > 12)
Clash(x,y) == x = y \/ x = "rw" \/ y = "rw"
SweepExact == Finished /\ V.kind = "pairs" =>
    /\ V.ab = (Overlap(0,V.b) /\ Clash(V.sa,V.sb))
    /\ V.ac = (Overlap(0,V.c) /\ ~V.alias /\ Clash(V.sa,V.sc))
    /\ V.bc = (Overlap(V.b,V.c) /\ Clash(V.sb,V.sc))
====

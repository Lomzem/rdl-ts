---- MODULE Address ----
EXTENDS Integers
CONSTANT Mutant
VARIABLE s

Finished == s.phase = "done"
Max(a,b) == IF a > b THEN a ELSE b
\* Two 32-bit registers with 8-bit access.
Unit(mode) == CASE mode = "compact" -> 1 [] mode = "fullalign" -> 8 [] OTHER -> 4

Init == s = [phase |-> "start"]
\* The top map has the alignment. The array is in a component inside it.
Open ==
    /\ s.phase = "start"
    /\ \E alignment \in {1,16}, kind \in {"regfile","mem","addrmap"}, mode \in {"compact","regalign","fullalign"}:
        s' = [phase |-> "open", kind |-> kind, mode |-> mode, alignment |-> alignment,
              inherited |-> CASE Mutant = "Inherited" -> 1
                              [] kind = "addrmap" /\ Mutant # "Nested" -> 1
                              [] OTHER -> alignment]
\* The previous register ends at the cursor. Another register at address 64 can come before it.
Place ==
    /\ s.phase = "open"
    /\ \E previous \in ({1,3,4,5,8,9} \X {FALSE}) \cup ({1,5} \X {TRUE}), request \in {1,2,16}:
        LET own == CASE Mutant = "Mode" /\ request > 1 -> request
                     [] Mutant = "Request" -> Unit(s.mode)
                     [] OTHER -> Max(Unit(s.mode), request)
            align == Max(own, s.inherited)
            from == IF previous[2] /\ Mutant = "Previous" THEN 65 ELSE previous[1]
        IN s' = [phase |-> "done", vector |->
                 [kind |-> s.kind, mode |-> s.mode, alignment |-> s.alignment, cursor |-> previous[1],
                  first |-> previous[2], request |-> request,
                  address |-> ((from+align-1) \div align)*align]]
V == s.vector

Done == Finished /\ UNCHANGED s
Next == Open \/ Place \/ Done

Mode == Finished => V.address % Unit(V.mode) = 0
Request == Finished => V.address % V.request = 0
Inherited == Finished /\ V.kind # "addrmap" => V.address % V.alignment = 0
Previous == Finished => V.address \in V.cursor..V.cursor+15
Nested == Finished /\ V.kind = "addrmap" => V.address < V.cursor + Max(Unit(V.mode), V.request)
====

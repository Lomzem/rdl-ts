---- MODULE Export ----
EXTENDS Integers, Sequences, FiniteSets
CONSTANT Mutant
VARIABLE s

Finished == s.phase = "done"
Result(v) == [phase |-> "done", vector |-> v]

\* Two 4-byte registers a and A (or b) with field f. Uppercase stems may collide.
Init == s = [phase |-> "start"]
ToJson ==
    /\ s.phase = "start"
    /\ \E complete,collision \in BOOLEAN, address \in 4..12:
        s' = [phase |-> "json", complete |-> complete, collision |-> collision,
              address |-> address, json |-> complete \/ Mutant = "JsonFlag"]
Reject ==
    /\ s.phase = "json" /\ ~s.complete
    /\ s' = Result([complete |-> FALSE, collision |-> s.collision, address |-> s.address,
                    json |-> s.json, header |-> Mutant = "Closed", markdown |-> FALSE])
Header ==
    /\ s.phase = "json" /\ s.complete
    /\ s' = [phase |-> "emit", collision |-> s.collision, address |-> s.address,
              json |-> s.json, names |-> <<>>, fields |-> <<>>, offsets |-> <<>>]
Define ==
    /\ s.phase = "emit" /\ Len(s.names)<2
    /\ LET first == Len(s.names)=0
           stem == IF first \/ s.collision THEN "A" ELSE "B"
           name == IF ~first /\ s.names[1]=stem /\ Mutant # "Unique" THEN "A_2" ELSE stem
           field == IF first THEN "A_F" ELSE IF ~s.collision THEN "B_F"
                    ELSE IF Mutant = "Unique" THEN "A_F" ELSE "A_F_2"
           addr == IF first \/ Mutant = "Once" THEN 0 ELSE s.address
       IN s' = [s EXCEPT !.names = Append(@,name), !.fields = Append(@,field),
                       !.offsets = Append(@,addr)]
Markdown ==
    /\ s.phase = "emit" /\ Len(s.names)=2
    /\ s' = Result([complete |-> TRUE, collision |-> s.collision, address |-> s.address,
                    json |-> s.json, header |-> TRUE, markdown |-> TRUE,
                    first |-> s.names[1], second |-> s.names[2],
                    firstField |-> s.fields[1], secondField |-> s.fields[2],
                    a |-> s.offsets[1], b |-> s.offsets[2], size |-> 4,
                    padding |-> s.address - IF Mutant = "Sizes" THEN 5 ELSE 4])
V == s.vector

Done == Finished /\ UNCHANGED s
Next == ToJson \/ Reject \/ Header \/ Define \/ Markdown \/ Done

Closed == Finished => V.header = V.complete /\ V.markdown = V.complete
JsonFlag == Finished => V.json = V.complete
Unique == Finished /\ V.complete => Cardinality({V.first,V.second,V.firstField,V.secondField}) = 4
Once == Finished /\ V.complete => V.a = 0 /\ V.b = V.address
Sizes == Finished /\ V.complete => V.size >= 0 /\ V.padding >= 0
====

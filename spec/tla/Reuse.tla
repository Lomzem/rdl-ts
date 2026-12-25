---- MODULE Reuse ----
EXTENDS Integers, Sequences, FiniteSets
CONSTANT Mutant
VARIABLE s

Finished == s.phase = "done"
Result(v) == [phase |-> "done", vector |-> v]

\* A declaration has version 0 or 1. Each of them decides one value of the map. An edit changes one.
Kinds == {"macro", "default", "property", "parameter", "type", "inner", "sibling"}
Zero == [k \in Kinds |-> 0]
\* Every instance can depend on these, so a change of one of them reuses nothing.
Everywhere == {"default", "property", "parameter"}
\* Names of declarations in the text of others. The register with the type also has the inner type.
Mentions == [k \in Kinds |-> IF k = "type" THEN {"inner"} ELSE {}]

\* What the analysis elaborates again, if the text changed from `old` to `new`.
Missed == CASE Mutant = "Macro" -> "macro" [] Mutant = "Default" -> "default"
            [] Mutant = "Property" -> "property" [] Mutant = "Parameter" -> "parameter"
            [] Mutant = "Type" -> "type" [] Mutant = "Inner" -> "inner"
            [] Mutant = "Sibling" -> "sibling" [] OTHER -> ""
Changed(old, new) == {k \in Kinds : old[k] # new[k] /\ Missed # k}
Affected(old, new) ==
    LET direct == Changed(old, new)
        named == {k \in Kinds : Mentions[k] \cap {j \in Kinds : old[j] # new[j]} # {}
                                /\ Missed # "inner"}
    IN IF direct \cap Everywhere # {} THEN Kinds
       ELSE direct \cup named
\* The register `type` gives the values of both types.
Values(old, new) ==
    LET again == Affected(old.text, new)
        owner(k) == IF k = "inner" THEN "type" ELSE k
    IN [k \in Kinds |-> IF owner(k) \in again THEN new[k] ELSE old.values[k]]
Fresh(text) == [text |-> text, values |-> text]
Toggle(text, k) == [text EXCEPT ![k] = 1 - @]

Init == s = [phase |-> "start"]
\* The first text is analyzed without an earlier project.
Open ==
    /\ s.phase = "start"
    /\ s' = [phase |-> "open", text |-> Zero, first |-> Fresh(Zero), last |-> Fresh(Zero),
             edit |-> "", analyzed |-> FALSE]
\* The project after the first edit has an analysis or not. Without one it passes on the earlier one.
FirstEdit ==
    /\ s.phase = "open"
    /\ \E k \in Kinds, analyzed \in BOOLEAN:
        LET text == Toggle(Zero, k)
        IN s' = [s EXCEPT !.phase = "edited", !.text = text, !.edit = k, !.analyzed = analyzed,
                          !.last = IF analyzed THEN [text |-> text, values |-> Values(s.first, text)]
                                   ELSE @]
\* The second edit starts from the last project or again from the first one.
SecondEdit ==
    /\ s.phase = "edited"
    /\ \E k \in Kinds, older \in BOOLEAN:
        LET text == Toggle(s.text, k)
            base == IF older THEN s.first ELSE s.last
        IN s' = [phase |-> "analyzed", text |-> text, edits |-> <<s.edit, k>>,
                 analyzed |-> s.analyzed, older |-> older, values |-> Values(base, text)]
Finish ==
    /\ s.phase = "analyzed"
    /\ s' = Result([first |-> s.edits[1], second |-> s.edits[2], analyzed |-> s.analyzed,
                    older |-> s.older, values |-> s.values])

Done == Finished /\ UNCHANGED s
Next == Open \/ FirstEdit \/ SecondEdit \/ Finish \/ Done

IsFresh(k) == s.phase = "analyzed" => s.values[k] = s.text[k]
Macro == IsFresh("macro")
Default == IsFresh("default")
Property == IsFresh("property")
Parameter == IsFresh("parameter")
Type == IsFresh("type")
Inner == IsFresh("inner")
Sibling == IsFresh("sibling")
====

---- MODULE Elaborate ----
EXTENDS Integers, Sequences, FiniteSets
CONSTANT Mutant
VARIABLE s

Finished == s.phase = "done"
Result(v) == [phase |-> "done", vector |-> v]

Init == s = [phase |-> "start"]
Register ==
    /\ s.phase = "start"
    /\ \E early,dup,global,local \in BOOLEAN:
        LET names == IF early THEN {} ELSE {"ctrl"}
            defaults == IF dup THEN {"sw"} ELSE {}
        IN s' = [phase |-> "resolve", early |-> early, dup |-> dup, global |-> global, local |-> local,
                 orderError |-> "ctrl" \notin names /\ Mutant # "Declared",
                 duplicate |-> "sw" \in defaults /\ Mutant # "DefaultOnce"]
Inherit ==
    /\ s.phase = "resolve"
    /\ LET lexical == IF s.global THEN "global_rst" ELSE ""
           instance == IF s.local THEN "local_rst" ELSE ""
           reset == IF lexical # "" /\ Mutant # "Lexical" THEN lexical ELSE instance
       IN s' = [phase |-> "report", root |-> TRUE, gap |-> FALSE,
                errors |-> s.orderError \/ s.duplicate,
                data |-> [kind |-> "scope", early |-> s.early, dup |-> s.dup,
                          global |-> s.global, local |-> s.local, reset |-> reset,
                          orderError |-> s.orderError, duplicate |-> s.duplicate]]
\* Constant assignments are bound before the children exist, unless a default could apply after them.
BindConstants ==
    /\ s.phase = "start"
    /\ \E hasDefault,assigned,constant,dynamic \in BOOLEAN:
        /\ constant => assigned
        /\ LET early == constant /\ (~hasDefault \/ Mutant = "DefaultsFirst")
           IN s' = [phase |-> "bind", hasDefault |-> hasDefault, assigned |-> assigned,
                    constant |-> constant, dynamic |-> dynamic,
                    bound |-> early \/ Mutant = "Resumes",
                    origin |-> IF early THEN "assignment" ELSE "builtin"]
Bind ==
    /\ s.phase = "bind"
    /\ LET inherited == IF s.hasDefault THEN "default" ELSE s.origin
           local == IF s.assigned /\ ~s.bound THEN "assignment" ELSE inherited
           origin == IF s.dynamic /\ Mutant # "PropertyPrecedence" THEN "dynamic" ELSE local
       IN s' = [phase |-> "report", root |-> TRUE, gap |-> FALSE, errors |-> FALSE,
                data |-> [kind |-> "property", hasDefault |-> s.hasDefault, assigned |-> s.assigned,
                          constant |-> s.constant, dynamic |-> s.dynamic, origin |-> origin]]
Analyze ==
    /\ s.phase = "start"
    /\ \E root,gap \in BOOLEAN:
        s' = [phase |-> "report", root |-> root, gap |-> gap, errors |-> ~root \/ gap,
              data |-> [kind |-> "analysis", root |-> root, gap |-> gap]]
\* The declaration graph is A -> B -> leaf, A -> A or A -> B -> A.
Audit ==
    \/ /\ s.phase = "start"
       /\ \E kind \in {"struct","instance"}, edge \in 0..2:
           s' = [phase |-> "walk", kind |-> kind, edge |-> edge, seen |-> {}, node |-> 1]
    \/ /\ s.phase = "walk" /\ s.node # 0 /\ s.node \notin s.seen
       /\ LET next == IF s.node = 1 THEN (IF s.edge=1 THEN 1 ELSE 2)
                      ELSE IF s.edge=2 THEN 1 ELSE 0
          IN s' = [s EXCEPT !.seen = @ \cup {s.node}, !.node = next]
Build ==
    /\ s.phase = "walk" /\ (s.node = 0 \/ s.node \in s.seen)
    /\ LET cycle == s.node \in s.seen /\ Mutant # "Acyclic"
       IN s' = [phase |-> "report", root |-> TRUE, gap |-> FALSE, errors |-> cycle,
                data |-> [kind |-> s.kind, edge |-> s.edge, cycle |-> cycle]]
Output ==
    /\ s.phase = "report"
    /\ LET status == IF ~s.root THEN "failed" ELSE
                     IF (s.errors \/ s.gap) /\ Mutant # "Status" THEN "partial" ELSE "valid"
       IN s' = Result([kind |-> s.data.kind, status |-> status, data |-> s.data])
V == s.vector
D == V.data
Scope == Finished /\ V.kind = "scope"

Done == Finished /\ UNCHANGED s
Next == Register \/ BindConstants \/ Bind \/ Audit \/ Build \/ Inherit \/ Analyze \/ Output \/ Done

Declared == Scope => D.orderError = D.early
DefaultOnce == Scope => D.duplicate = D.dup
Lexical == Scope => D.reset = (IF D.global THEN "global_rst" ELSE IF D.local THEN "local_rst" ELSE "")
Acyclic == Finished /\ V.kind \in {"struct","instance"} => D.cycle = (D.edge # 0)
Assigned == Finished /\ V.kind = "property" /\ D.assigned /\ ~D.dynamic
DefaultsFirst == Assigned /\ D.constant => D.origin = "assignment"
Resumes == Assigned /\ ~D.constant => D.origin = "assignment"
PropertyPrecedence == Finished /\ V.kind = "property" =>
    D.origin = CASE D.dynamic -> "dynamic"
                 [] ~D.dynamic /\ D.assigned -> "assignment"
                 [] ~D.dynamic /\ ~D.assigned /\ D.hasDefault -> "default"
                 [] OTHER -> "builtin"
Status == Finished =>
    CASE V.kind = "analysis" -> V.status = (IF ~D.root THEN "failed" ELSE IF D.gap THEN "partial" ELSE "valid")
      [] V.kind = "scope" -> (V.status = "partial") = (D.duplicate \/ D.orderError)
      [] V.kind = "property" -> V.status = "valid"
      [] OTHER -> (V.status = "partial") = D.cycle
====

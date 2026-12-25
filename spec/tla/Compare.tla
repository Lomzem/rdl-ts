---- MODULE Compare ----
EXTENDS Integers, Sequences, FiniteSets, TLC
CONSTANT Mutant
VARIABLE s

Finished == s.phase = "done"

\* One address map holds up to two 4-byte registers. Registers with equal content differ only in
\* name and address. A content that is a name is a reference to the register with that name. The old
\* map is one of five up to a new choice of names, places and contents. "c" is the first new name.
\* No rule reads a name except to test if two are equal.
Reg(n,a,c) == [name |-> n, address |-> a, content |-> c]
Addresses == {0,4,8}
Contents == {"p","q"}
Linked == {Reg("a",0,"p"),Reg("b",4,"a")}
OldMaps == {{}, {Reg("a",0,"p")}, {Reg("a",0,"p"),Reg("b",4,"p")}, {Reg("a",0,"p"),Reg("b",4,"q")}}
NewNames == {{}, {"a"}, {"b"}, {"c"}, {"a","b"}, {"a","c"}, {"b","c"}, {"c","d"}}
Places(names) == {f \in [names -> Addresses]: \A x,y \in names: f[x] = f[y] => x = y}
NewMaps == UNION {{{Reg(n,at[n],has[n]): n \in names}: at \in Places(names), has \in [names -> Contents]}:
                  names \in NewNames}
\* One register reads the other in each of these maps.
LinkedMaps == UNION {{{Reg(n,at[n],IF n = read THEN "p" ELSE read): n \in names}:
                      at \in Places(names), read \in names}: names \in {{"a","c"}, {"b","c"}, {"c","d"}}}
\* An incomplete map can miss a register, so these maps come with every pair of flags. The top
\* address map has the same name in both maps, or not.
PartialMaps == {{}, {Reg("a",0,"p")}, {Reg("c",0,"p")}}

Lefts(pairs) == {p[1]: p \in pairs}
Rights(pairs) == {p[2]: p \in pairs}
\* A reference to a register with a pair is a reference to its counterpart.
Now(pairs,c) == IF \E p \in pairs: p[1].name = c THEN (CHOOSE p \in pairs: p[1].name = c)[2].name ELSE c
Same(pairs,x,y) == Now(pairs,x.content) = y.content
SamePlace(pairs,x,y) == x.address = y.address /\ Same(pairs,x,y)
Lowest(x,side) == \A y \in side: x.content = y.content => x.address <= y.address
ByPath(left,right) ==
    {p \in left \X right: p[1].name = p[2].name /\ (Mutant = "PathFirst" => p[1].content = p[2].content)}
\* A pair needs a key that no other register on either side has.
ByPlace(pairs,left,right) ==
    {p \in left \X right: SamePlace(pairs,p[1],p[2])
        /\ \A x \in left \ {p[1]}: ~SamePlace(pairs,x,p[2])
        /\ \A y \in right \ {p[2]}: ~SamePlace(pairs,p[1],y)}
ByContent(pairs,left,right) ==
    {p \in left \X right: Same(pairs,p[1],p[2])
        /\ (Mutant \in {"InferredUnique","OneToOne"}
              \/ \A x \in left \ {p[1]}: ~Same(pairs,x,p[2]))
        /\ (Mutant \in {"InferredUnique","OneToOne","Mirror"}
              \/ \A y \in right \ {p[2]}: ~Same(pairs,p[1],y))
        /\ (Mutant = "InferredUnique" => Lowest(p[1],left))
        /\ (Mutant \in {"InferredUnique","Mirror"} => Lowest(p[2],right))}

Init == s = [phase |-> "start"]
Choose ==
    /\ s.phase = "start"
    /\ \E old \in OldMaps \cup {Linked}, new \in NewMaps \cup LinkedMaps, whole, complete, top \in BOOLEAN:
        /\ \/ whole /\ complete /\ top /\ (old = Linked <=> new \in LinkedMaps)
           \/ old = {Reg("a",0,"p")} /\ new \in PartialMaps
        /\ s' = [phase |-> "path", old |-> old, new |-> new, whole |-> whole, complete |-> complete,
                 top |-> top, left |-> old, right |-> new, paths |-> {}, inferred |-> {}]
\* Content proves nothing if a register that nobody can see has it too.
Known(t) == t.whole /\ t.complete
\* Two top address maps with different names are a pair only if there can be no other one.
TopsArePair(t) == t.top \/ Known(t)
MatchPath ==
    /\ s.phase = "path"
    /\ LET pairs == IF TopsArePair(s) \/ Mutant = "TopFirst" THEN ByPath(s.left,s.right) ELSE {}
       IN s' = [s EXCEPT !.phase = "rest", !.paths = pairs, !.right = @ \ Rights(pairs),
                !.left = {x \in @ \ Lefts(pairs): Mutant = "NoneLost" => x.address = 0}]
Links(t) == IF Mutant = "NoneMissed" THEN t.paths ELSE t.paths \cup t.inferred
PlacePairs(t) == IF Known(t) THEN ByPlace(Links(t),t.left,t.right) ELSE {}
ContentPairs(t) == IF Known(t) THEN ByContent(Links(t),t.left,t.right) ELSE {}
Join(pairs) == s' = [s EXCEPT !.inferred = @ \cup pairs, !.left = @ \ Lefts(pairs), !.right = @ \ Rights(pairs)]
MatchPlace == s.phase = "rest" /\ PlacePairs(s) # {} /\ Join(PlacePairs(s))
MatchContent == s.phase = "rest" /\ PlacePairs(s) = {} /\ ContentPairs(s) # {} /\ Join(ContentPairs(s))

\* `known` is true if the other map is complete.
Lone(known,gone) == IF known \/ Mutant = "Undetermined" THEN gone ELSE "undetermined"
Fate(t,known,gone,x) ==
    IF \E p \in t.paths: x \in {p[1],p[2]} THEN "named"
    ELSE IF \E p \in t.inferred: x \in {p[1],p[2]} THEN "inferred"
    ELSE Lone(known,gone)
OldFate(t,x) == Fate(t, t.complete, "removed", x)
NewFate(t,x) == Fate(t, t.whole, "added", x)
TopFate(t,known,gone) == IF t.top THEN "named" ELSE IF Known(t) THEN "inferred" ELSE Lone(known,gone)
Partner(t,x) ==
    LET others == {p[1]: p \in {p \in t.paths \cup t.inferred: p[2] = x}}
                  \cup {p[2]: p \in {p \in t.paths \cup t.inferred: p[1] = x}}
    IN IF others = {} THEN "-" ELSE (CHOOSE y \in others: TRUE).name
\* "address content partner fate", or "" if the map has no register with this name.
Entry(t,map,FateOf(_,_),n) ==
    LET x == CHOOSE x \in map: x.name = n
    IN IF ~\E y \in map: y.name = n THEN ""
       ELSE ToString(x.address) \o " " \o x.content \o " " \o Partner(t,x) \o " " \o FateOf(t,x)
Vector(t) ==
    LET old(n) == Entry(t,t.old,OldFate,n)
        new(n) == Entry(t,t.new,NewFate,n)
    IN [whole |-> t.whole, complete |-> t.complete,
        oldTop |-> TopFate(t,t.complete,"removed"), newTop |-> TopFate(t,t.whole,"added"),
        old |-> [a |-> old("a"), b |-> old("b")],
        new |-> [a |-> new("a"), b |-> new("b"), c |-> new("c"), d |-> new("d")]]
Finish ==
    /\ s.phase = "rest"
    /\ PlacePairs(s) \cup ContentPairs(s) = {}
    /\ s' = [phase |-> "done", result |-> s, vector |-> Vector(s)]

Done == Finished /\ UNCHANGED s
Next == Choose \/ MatchPath \/ MatchPlace \/ MatchContent \/ Finish \/ Done

R == s.result
Pairs == R.paths \cup R.inferred
\* All rules on two maps in one step.
RECURSIVE Close(_,_,_)
Close(pairs,left,right) ==
    LET place == ByPlace(pairs,left,right)
        found == IF place # {} THEN place ELSE ByContent(pairs,left,right)
    IN IF found = {} THEN pairs ELSE Close(pairs \cup found, left \ Lefts(found), right \ Rights(found))
Match(left,right) ==
    LET paths == ByPath(left,right) IN Close(paths, left \ Lefts(paths), right \ Rights(paths))
OneToOne == Finished => \A p,q \in Pairs: p[1] = q[1] <=> p[2] = q[2]
NoneLost == Finished => R.left = R.old \ Lefts(Pairs) /\ R.right = R.new \ Rights(Pairs)
Mirror == Finished /\ Known(R) => {<<p[2],p[1]>>: p \in Pairs} = Match(R.new,R.old)
PathFirst ==
    Finished /\ TopsArePair(R) => \A x \in R.old, y \in R.new: x.name = y.name => <<x,y>> \in Pairs
TopFirst == Finished /\ ~TopsArePair(R) => Pairs = {}
\* A register that the path or the place already explains is not a rival.
OldRivals(p) == {x \in R.old: Same(Pairs,x,p[2]) /\ \A q \in Pairs \ {p}: x # q[1]}
NewRivals(p) == {y \in R.new: Same(Pairs,p[1],y) /\ \A q \in Pairs \ {p}: y # q[2]}
InferredUnique ==
    Finished => \A p \in R.inferred: SamePlace(Pairs,p[1],p[2]) \/
        (Same(Pairs,p[1],p[2]) /\ OldRivals(p) = {p[1]} /\ NewRivals(p) = {p[2]})
\* A register with a unique content has a pair, also if its content is known only from another pair.
NoneMissed ==
    Finished /\ Known(R) => \A x \in R.left, y \in R.right: Same(Pairs,x,y) =>
        \/ \E z \in R.left \ {x}: Same(Pairs,z,y)
        \/ \E z \in R.right \ {y}: Same(Pairs,x,z)
Undetermined ==
    Finished /\ ~Known(R) =>
        /\ R.inferred = {}
        /\ ~R.complete => R.top \/ s.vector.oldTop = "undetermined"
        /\ ~R.whole => R.top \/ s.vector.newTop = "undetermined"
        /\ ~R.complete => \A x \in R.old: OldFate(R,x) # "removed"
        /\ ~R.whole => \A x \in R.new: NewFate(R,x) # "added"
====

---- MODULE Source ----
EXTENDS Integers, Sequences, FiniteSets
CONSTANT Mutant
VARIABLE s

Finished == s.phase = "done"
Result(v) == [phase |-> "done", vector |-> v]

\* text is a CR LF b CR c LF. Line numbers in the facade start at zero.
Text == <<"a","CR","LF","b","CR","c","LF">>
RECURSIVE Starts(_)
Starts(i) ==
    IF i = 0 THEN <<0>>
    ELSE IF Text[i] = "LF" \/ (Text[i] = "CR" /\ Text[i+1] # "LF")
         THEN Append(Starts(i-1),i) ELSE Starts(i-1)
RECURSIVE Locate(_,_,_,_), FirstAfter(_,_,_,_)
Locate(a,x,lo,hi) ==
    LET m == (lo+hi) \div 2 IN
    IF lo+1 >= hi THEN lo
    ELSE IF a[m+1] <= x THEN Locate(a,x,m,hi) ELSE Locate(a,x,lo,m)
FirstAfter(a,x,lo,hi) ==
    LET m == (lo+hi) \div 2 IN
    IF lo >= hi THEN lo
    ELSE IF a[m+1] < x \/ (Mutant # "LinearLookup" /\ a[m+1] = x)
         THEN FirstAfter(a,x,m+1,hi) ELSE FirstAfter(a,x,lo,m)
Init == s = [phase |-> "start"]
CreateLineIndex ==
    /\ s.phase = "start"
    /\ \E cut \in 1..6:
        s' = [phase |-> "search", lines |-> Starts(7), ends |-> <<cut,7>>,
              second |-> IF Mutant = "Contiguous" THEN cut+1 ELSE cut]
LocateOffset ==
    /\ s.phase = "search"
    /\ \E x \in 0..7:
        LET line == Locate(s.lines,x,0,Len(s.lines))
            col == x-s.lines[line+1]
            start == s.lines[line+1]
            stop == IF line+2 <= Len(s.lines) THEN s.lines[line+2] ELSE Len(Text)+1
            back == IF start+col < stop - (IF Mutant = "RoundTrip" THEN 1 ELSE 0) THEN start+col ELSE -1
        IN s' = Result([offset |-> x, cut |-> s.second, line |-> line, column |-> col,
                        back |-> back,
                        origin |-> FirstAfter(s.ends,x,0,2)])
V == s.vector

Done == Finished /\ UNCHANGED s
Next == CreateLineIndex \/ LocateOffset \/ Done

Contiguous == s.phase = "search" => 0 < s.ends[1] /\ s.ends[1] = s.second /\ s.second < s.ends[2]
RoundTrip == Finished => V.back = V.offset /\ V.column = V.offset - <<0,3,5,7>>[V.line+1]
LinearLookup == Finished =>
    /\ V.line = Cardinality({a \in {3,5,7}: a <= V.offset})
    /\ V.origin = Cardinality({a \in {V.cut,7}: a <= V.offset})
====

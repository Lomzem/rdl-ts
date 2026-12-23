---- MODULE Values ----
EXTENDS Integers, Sequences, FiniteSets
CONSTANT Mutant
VARIABLE s

Finished == s.phase = "done"
Result(v) == [phase |-> "done", vector |-> v]

\* Numeric representatives are one-bit 1 and 0. The enum is user-defined.
Kinds == {"integer","zero","boolean","string","enum","enumType","array","struct","reference"}
Numeric == {"integer","zero","boolean","enum"}
UnaryOps == {"+","-","!","~","&","~&","|","~|","^","~^","^~"}
BinaryOps == {"**","*","/","%","+","-","<<",">>","<","<=",">",">=","==","!=",
              "&","^","^~","~^","|","&&","||"}
Bool(b) == IF b THEN "true" ELSE "false"
Bit(n) == IF n % 2 = 0 THEN "zero" ELSE "one"
N(k) == IF k = "zero" THEN 0 ELSE 1
UnaryValue(op,k) ==
    IF k \notin Numeric THEN "type"
    ELSE CASE op \in {"+","-"} -> Bit(N(k))
           [] op = "~" -> Bit(1-N(k))
           [] OTHER -> Bool((N(k) = 1) = (op \in {"&","|","^"}))
Same(l,r) ==
    (l = r /\ l \notin {"reference","enumType"}) \/
    (l \in Numeric \ {"enum"} /\ r \in Numeric \ {"enum"})
BinaryValue(op,l,r) ==
    LET a == N(l) b == N(r) IN
    CASE op \in {"==","!="} -> IF Same(l,r) THEN Bool((a=b) = (op="==")) ELSE "type"
      [] OTHER ->
        IF op \in {"&&","||"} /\ l \notin Numeric THEN "type"
        ELSE IF (op="&&" /\ a=0) \/ (op="||" /\ a=1) THEN Bool(a=1)
        ELSE IF l \notin Numeric \/ r \notin Numeric
             THEN IF "reference" \in {l,r} THEN "nonconstant" ELSE "type"
        ELSE CASE op \in {"/","%"} /\ b=0 -> "zeroError"
               [] op = "<" -> Bool(a<b)
               [] op = ">" -> Bool(a>b)
               [] op = "<=" -> Bool(a<=b)
               [] op = ">=" -> Bool(a>=b)
               [] op \in {"&&","||"} -> Bool(b=1)
               [] op = "**" -> Bit(IF b=0 THEN 1 ELSE a)
               [] op \in {"<<",">>"} -> Bit(IF b=0 THEN a ELSE 0)
               [] op \in {"+","-","^"} -> Bit(a+b)
               [] op \in {"^~","~^"} -> Bit(1+a+b)
               [] op = "|" -> Bit(IF a+b>0 THEN 1 ELSE 0)
               [] op = "%" -> Bit(0)
               [] OTHER -> Bit(a*b)
Init == s = [phase |-> "start"]
Unary ==
    /\ s.phase = "start"
    /\ \E op \in UnaryOps, k \in Kinds:
        s' = Result([kind |-> "unary", op |-> op, lhs |-> k,
                     verdict |-> IF Mutant = "Total" /\ k = "array" THEN "throw" ELSE UnaryValue(op,k)])
Binary ==
    /\ s.phase = "start"
    /\ \E op \in BinaryOps, k \in Kinds:
        LET F(r) == BinaryValue(op,k,r)
        IN s' = Result([kind |-> "binary", op |-> op, lhs |-> k, integer |-> F("integer"),
                        zero |-> F("zero"), boolean |-> F("boolean"), string |-> F("string"),
                        enum |-> F("enum"), enumType |-> F("enumType"), reference |-> F("reference"),
                        array |-> F("array"), struct |-> F("struct")])
\* Each sized literal has four characters. Evaluation spends one unit before scanning it.
Literal ==
    /\ s.phase = "start"
    /\ \E width \in 1..3, n \in 0..9, work \in {1,4,5,6}:
        LET paid == work >= 5
            bad == n >= 2^width /\ Mutant # "Overflow"
        IN s' = Result([kind |-> "literal", width |-> width, n |-> n, work |-> work,
                        remaining |-> work - IF paid \/ Mutant = "Work" THEN 5 ELSE 1,
                        verdict |-> IF ~paid THEN "resource" ELSE IF bad THEN "literal-overflow" ELSE "ok",
                        value |-> n % (2^width)])
Cast ==
    /\ s.phase = "start"
    /\ \E target \in {1,2,3,64}, n \in 0..15:
        LET width == IF Mutant = "CastWidth" /\ target=64 THEN 4 ELSE target
            val == IF width=64 \/ Mutant = "Sized" THEN n ELSE n % (2^width)
        IN s' = Result([kind |-> "cast", target |-> target, n |-> n, width |-> width, value |-> val])
V == s.vector
Outcomes == {"one","zero","true","false","type","nonconstant","zeroError"}

Done == Finished /\ UNCHANGED s
Next == Unary \/ Binary \/ Literal \/ Cast \/ Done

Total == Finished =>
    /\ (V.kind = "unary" => V.verdict \in Outcomes)
    /\ (V.kind = "binary" => \A k \in Kinds: V[k] \in Outcomes)
Sized == Finished /\ V.kind \in {"cast","literal"} =>
    V.value >= 0 /\ (IF V.width = 64 THEN V.value <= 15 ELSE V.value < 2^V.width)
Overflow == Finished /\ V.kind = "literal" /\ V.work >= 5 => (V.verdict = "literal-overflow") = (V.n >= 2^V.width)
CastWidth == Finished /\ V.kind = "cast" =>
    V.target = V.width /\ (IF V.target = 64 THEN V.value = V.n ELSE V.value = V.n % (2^V.target))
Work == Finished /\ V.kind = "literal" => V.remaining >= 0
====

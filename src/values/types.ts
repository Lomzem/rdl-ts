import type { Limits, Result, SourceRange } from "../source/index.js";
export interface BooleanValue {
  readonly kind: "boolean";
  readonly value: boolean;
}
export interface StringValue {
  readonly kind: "string";
  readonly value: string;
}
export interface IntegerValue {
  readonly kind: "integer";
  readonly value: bigint;
  readonly width?: number;
  /** @internal Present if the source asks for 64 bits, which a number without a size also has. */
  readonly sized?: true;
}
export interface EnumMemberValue {
  readonly name: string;
  readonly value: bigint;
  readonly width?: number;
  /** @internal */
  readonly sized?: true;
}
export interface EnumValue {
  readonly kind: "enum";
  readonly enumName: string;
  readonly memberName: string;
  readonly value: bigint;
  readonly width?: number;
  /** @internal */
  readonly sized?: true;
}
export interface EnumTypeValue {
  readonly kind: "enumType";
  readonly name: string;
  readonly members: readonly EnumMemberValue[];
}
export interface StructValue {
  readonly kind: "struct";
  readonly structType: string;
  readonly declaredType?: string;
  readonly fields: Readonly<Record<string, RdlValue>>;
}
export interface ArrayValue {
  readonly kind: "array";
  readonly elementType?: string;
  readonly elements: readonly RdlValue[];
}
export interface ReferenceSegment {
  readonly name: string;
  readonly indices?: readonly bigint[];
}
export interface ReferenceValue {
  readonly kind: "reference";
  readonly path: readonly ReferenceSegment[];
  readonly property?: string;
}
export type RdlValue =
  | BooleanValue
  | StringValue
  | IntegerValue
  | EnumValue
  | EnumTypeValue
  | StructValue
  | ArrayValue
  | ReferenceValue;
export interface ExpressionError {
  readonly code: string;
  readonly message: string;
  readonly range?: SourceRange;
}
export interface ExpressionContext {
  readonly resolve?: (name: string, typeOnly?: boolean) => RdlValue | undefined;
  readonly reference?: (path: string) => void;
  readonly struct?: (
    name: string,
    fields: Readonly<Record<string, RdlValue>>,
  ) => StructValue | undefined;
  readonly hasMember?: (type: string, member: string) => boolean;
  readonly isSubtype?: (derived: string, base: string) => boolean;
  /** Receives each enumerator that an operator reads as a number without a cast. */
  readonly readsNumber?: (value: EnumValue) => void;
  readonly limits?: Partial<Limits>;
  /** Receives the number of steps of an evaluation and of the bits that they read. */
  readonly spend?: (steps: number, bits: number) => void;
}
export type Evaluation = Result<RdlValue, ExpressionError>;

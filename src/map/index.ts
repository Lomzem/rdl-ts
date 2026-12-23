export type * from "./types.js";
export type {
  RdlValue,
  BooleanValue,
  StringValue,
  IntegerValue,
  EnumValue,
  EnumTypeValue,
  EnumMemberValue,
  StructValue,
  ArrayValue,
  ReferenceValue,
  ReferenceSegment,
} from "../values/index.js";
export { createMap, mapOfInstance } from "./register-map.js";

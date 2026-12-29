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
export { createMap, adoptMap } from "./register-map.js";
export { Assigned, MemberReset, Properties } from "./places.js";

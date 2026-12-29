import type { SourceRange } from "../source/index.js";
import type { RdlValue } from "../values/index.js";
import type { Instance, PropertyOrigin, PropertyValue, ResetMember } from "./types.js";

/*
 * Several maps can share one instance, and its text can be at another place in each source. So the
 * public objects show no place, and each map finds the place of the ranges that they hide here.
 */

/** A property value that knows its assignment. */
export class Assigned {
  readonly state = "known";
  readonly #range?: SourceRange;
  constructor(
    readonly value: RdlValue,
    readonly origin: PropertyOrigin,
    range?: SourceRange,
  ) {
    this.#range = range;
  }
  static rangeOf(property: PropertyValue | undefined) {
    return property && #range in property ? property.#range : undefined;
  }
}
Object.freeze(Assigned.prototype);

/** Only a direct enum reset needs a second place, the declaration of its type. */
export class MemberReset extends Assigned {
  readonly #member: ResetMember;
  constructor(value: RdlValue, origin: PropertyOrigin, range: SourceRange, member: ResetMember) {
    super(value, origin, range);
    this.#member = member;
  }
  static of(property: PropertyValue | undefined) {
    return property && #member in property ? property.#member : undefined;
  }
}
Object.freeze(MemberReset.prototype);

/** The properties of an instance, which know the statement and the component of the instance. */
export class Properties {
  [name: string]: PropertyValue;
  readonly #source: SourceRange;
  readonly #definition: SourceRange;
  constructor(source: SourceRange, definition: SourceRange) {
    this.#source = source;
    this.#definition = definition;
  }
  static sourceOf({ properties }: Instance) {
    return #source in properties ? properties.#source : undefined;
  }
  static definitionOf({ properties }: Instance) {
    return #definition in properties ? properties.#definition : undefined;
  }
}
Object.setPrototypeOf(Properties.prototype, null);
Reflect.deleteProperty(Properties.prototype, "constructor");
Object.freeze(Properties.prototype);

import { deepFreeze, named, type SourceProvenance, type SourceRange } from "../source/index.js";
import type {
  RegisterMap,
  Instance,
  MapInput,
  AddressHit,
  EnumProperty,
  VisibleEnum,
} from "./types.js";
import { elementOf, hitsAt } from "./elements.js";
import { locator, stepOf } from "./locate.js";
import { Assigned, MemberReset, Properties } from "./places.js";

function* walk(nodes: readonly Instance[]): Generator<Instance> {
  for (const node of nodes) {
    yield node;
    yield* walk(node.children);
  }
}
export function createMap({ complete, roots }: MapInput): RegisterMap {
  return adoptMap({ complete, roots: deepFreeze([...roots]) });
}
/**
 * Builds a map around deeply frozen trees. Trees can belong to several maps, so that a map after an
 * edit shares the instances that the edit did not change.
 */
export function adoptMap(
  input: MapInput,
  provenance?: (range: SourceRange) => SourceProvenance,
  enumsFor?: (declared: Instance, property: EnumProperty) => readonly VisibleEnum[],
): RegisterMap {
  const { roots } = input;
  const definitions = new WeakMap<SourceRange, SourceRange>();
  const elements = new WeakMap<Instance, Map<string, Instance>>();
  function element(node: Instance, indices: readonly bigint[]) {
    if (!indices.length) return node;
    const known = elements.get(node) ?? new Map<string, Instance>(),
      key = indices.join();
    const result = known.get(key) ?? elementOf(node, indices);
    if (result) elements.set(node, known.set(key, result));
    return result;
  }
  function find(path: string): Instance | undefined {
    let level = roots,
      result: Instance | undefined;
    for (const part of path.split(".")) {
      const step = stepOf(part),
        node = step && named(level, step.name);
      result = node && element(node, step.indices);
      if (!result) return;
      level = result.children;
    }
    return result;
  }
  const locate = locator(roots, { find, element });
  /** Asks the array for the place of an element, because an element is a copy. */
  function place(instance: Instance, rangeOf: (declared: Instance) => SourceRange | undefined) {
    const found = locate(instance),
      range = found && rangeOf(found.declared);
    return range && provenance?.(range);
  }
  function at(address: bigint): readonly AddressHit[] {
    const hits: AddressHit[] = [];
    function visit(node: Instance, outer: readonly bigint[]) {
      if (!("address" in node)) return;
      for (const indices of hitsAt(node, address)) {
        const instance = element(node, indices);
        if (!instance || !("address" in instance)) continue;
        const coordinates = [...outer, ...indices];
        hits.push({ instance, indices: coordinates, offset: address - instance.address });
        for (const child of instance.children) visit(child, coordinates);
      }
    }
    for (const root of roots) visit(root, []);
    return hits.sort((a, b) => {
      if (a.instance.path < b.instance.path) return -1;
      if (a.instance.path > b.instance.path) return 1;
      return 0;
    });
  }
  const map: RegisterMap = {
    roots,
    complete: input.complete,
    find,
    at,
    walk: () => walk(roots),
    *registers() {
      for (const instance of walk(roots)) if (instance.kind === "reg") yield instance;
    },
    *fields() {
      for (const instance of walk(roots)) if (instance.kind === "field") yield instance;
    },
    parentOf: (instance) => locate(instance)?.parent,
    source: (instance) => place(instance, (declared) => Properties.sourceOf(declared)),
    definition: (instance) => place(instance, (declared) => Properties.definitionOf(declared)),
    propertySource: (instance, name) =>
      place(instance, ({ properties }) => Assigned.rangeOf(properties[name])),
    enumsFor(field, property = "encode") {
      const found = locate(field);
      return found && enumsFor?.(found.declared, property);
    },
    resetMember(field) {
      const member = MemberReset.of(locate(field)?.declared.properties.reset);
      if (!member || !provenance) return;
      let definition = definitions.get(member.definition);
      if (!definition) {
        definition = provenance(member.definition).range;
        definitions.set(member.definition, definition);
      }
      return Object.freeze({ type: member.type, name: member.name, definition });
    },
    effectiveProperty(instance, name) {
      if (Object.hasOwn(instance.properties, name) && locate(instance))
        return instance.properties[name];
    },
  };
  return Object.freeze(map);
}

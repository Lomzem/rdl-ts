import { deepFreeze, named, type SourceProvenance, type SourceRange } from "../source/index.js";
import type { RegisterMap, Instance, MapInput, AddressHit } from "./types.js";
import { elementOf, hitsAt, indicesOf } from "./elements.js";
import { Assigned, Properties } from "./places.js";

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
): RegisterMap {
  const { roots } = input;
  const elements = new Map<string, Instance>();
  function element(node: Instance, indices: readonly bigint[]) {
    if (!indices.length) return node;
    const path = node.path + indices.map((i) => `[${i}]`).join("");
    const cached = elements.get(path);
    if (cached) return cached;
    const result = elementOf(node, indices);
    if (result) elements.set(path, result);
    return result;
  }
  function find(path: string): Instance | undefined {
    let level = roots,
      result: Instance | undefined;
    for (const part of path.split(".")) {
      const match = /^([A-Za-z_][A-Za-z_0-9$]*)((?:\[\d+\])*)$/u.exec(part);
      const node = match?.[1] ? named(level, match[1]) : undefined;
      const indices = indicesOf(match?.[2] ?? "");
      if (!node || !indices) return;
      result = element(node, indices);
      if (!result) return;
      level = result.children;
    }
    return result;
  }
  const owns = (instance: Instance) => find(instance.path) === instance;
  /** Asks the array for the place of an element, because an element is a copy. */
  function place(instance: Instance, rangeOf: (declared: Instance) => SourceRange | undefined) {
    const declared = owns(instance) && find(instance.path.replaceAll(/\[\d+\]/gu, ""));
    const range = declared ? rangeOf(declared) : undefined;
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
    parentOf(instance) {
      const end = instance.path.lastIndexOf(".");
      if (end >= 0 && owns(instance)) return find(instance.path.slice(0, end));
    },
    source: (instance) => place(instance, (declared) => Properties.sourceOf(declared)),
    definition: (instance) => place(instance, (declared) => Properties.definitionOf(declared)),
    propertySource: (instance, name) =>
      place(instance, ({ properties }) => Assigned.rangeOf(properties[name])),
    effectiveProperty(instance, name) {
      if (Object.hasOwn(instance.properties, name) && owns(instance))
        return instance.properties[name];
    },
  };
  return Object.freeze(map);
}

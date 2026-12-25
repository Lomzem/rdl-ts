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
/** One name of a path, with the indices after it. */
function stepOf(part: string) {
  const match = /^([A-Za-z_][A-Za-z_0-9$]*)((?:\[\d+\])*)$/u.exec(part);
  const indices = indicesOf(match?.[2] ?? "");
  return match?.[1] && indices ? { name: match[1], indices } : undefined;
}
interface Found {
  readonly own: Instance;
  /** The instance that the source declares. It differs from `own` in an element of an array. */
  readonly declared: Instance;
  readonly parent?: Instance;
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
  /** Finds an instance itself, because an incomplete map can have two with one path. */
  function locate(instance: Instance): Found | undefined {
    const { path } = instance;
    const own = find(path),
      declared = own === instance ? find(path.replaceAll(/\[\d+\]/gu, "")) : undefined;
    if (declared) {
      const outer = path.slice(0, Math.max(0, path.lastIndexOf(".")));
      return { own: instance, declared, parent: find(outer) };
    }
    const steps = path.split(".").map(stepOf);
    const visit = (depth: number, level: readonly Instance[], outer?: Found): Found | undefined => {
      const step = steps[depth];
      for (const [i, node] of step ? level.entries() : []) {
        const copy = node.name === step?.name ? element(node, step.indices) : undefined;
        const source = outer ? outer.declared.children[i] : node;
        if (!copy || !source) continue;
        const found = { own: copy, declared: source, parent: outer?.own };
        if (copy === instance) return found;
        const inner = visit(depth + 1, copy.children, found);
        if (inner) return inner;
      }
    };
    return visit(0, roots);
  }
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
    effectiveProperty(instance, name) {
      if (Object.hasOwn(instance.properties, name) && locate(instance))
        return instance.properties[name];
    },
  };
  return Object.freeze(map);
}

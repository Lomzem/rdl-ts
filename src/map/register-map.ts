import { deepFreeze, named } from "../source/index.js";
import type { RegisterMap, Instance, MapInput, AddressHit } from "./types.js";
import { elementOf, hitsAt, indicesOf } from "./elements.js";
const owners = new WeakMap<Instance, RegisterMap>();
export function mapOfInstance(instance: Instance) {
  return owners.get(instance);
}

function* walk(nodes: readonly Instance[]): Generator<Instance> {
  for (const node of nodes) {
    yield node;
    yield* walk(node.children);
  }
}
function unownedTree(node: Instance): Instance {
  const children = node.children.map(unownedTree);
  if (owners.has(node) || children.some((child, i) => child !== node.children[i]))
    return { ...node, children };
  return node;
}
export function createMap({ complete, roots }: MapInput): RegisterMap {
  return adoptMap({ complete, roots: deepFreeze(roots.map(unownedTree)) });
}
/** Builds a map around deeply frozen trees that belong to no other map. */
export function adoptMap(input: MapInput): RegisterMap {
  const { roots } = input;
  const elements = new Map<string, Instance>();
  function own(node: Instance) {
    owners.set(node, map);
    for (const child of node.children) own(child);
  }
  function element(node: Instance, indices: readonly bigint[]) {
    if (!indices.length) return node;
    const path = node.path + indices.map((i) => `[${i}]`).join("");
    const cached = elements.get(path);
    if (cached) return cached;
    const result = elementOf(node, indices);
    if (!result) return;
    own(result);
    elements.set(path, result);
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
      if (end >= 0 && owners.get(instance) === map) return find(instance.path.slice(0, end));
    },
    effectiveProperty(instance, name) {
      if (owners.get(instance) === map && Object.hasOwn(instance.properties, name))
        return instance.properties[name];
    },
  };
  for (const root of roots) own(root);
  return Object.freeze(map);
}

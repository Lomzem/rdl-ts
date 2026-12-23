import { deepFreeze } from "../source/index.js";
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
export function createMap(input: MapInput): RegisterMap {
  const roots = deepFreeze(input.roots.map(unownedTree));
  const parents = new WeakMap<Instance, Instance>();
  const paths = new Map<string, Instance>();
  function register(node: Instance, parent?: Instance) {
    owners.set(node, map);
    if (parent) parents.set(node, parent);
    paths.set(node.path, node);
    for (const child of node.children) register(child, node);
  }
  function element(node: Instance, indices: readonly bigint[]) {
    if (!indices.length) return node;
    const path = node.path + indices.map((i) => `[${i}]`).join("");
    const cached = paths.get(path);
    if (cached) return cached;
    const result = elementOf(node, indices);
    if (result) register(result, parents.get(node));
    return result;
  }
  function find(path: string): Instance | undefined {
    const exact = paths.get(path);
    if (exact) return exact;
    let prefix = "",
      result: Instance | undefined;
    for (const part of path.split(".")) {
      const match = /^([A-Za-z_][A-Za-z_0-9$]*)((?:\[\d+\])*)$/u.exec(part);
      if (!match) return;
      const node = paths.get(prefix + match[1]);
      const indices = indicesOf(match[2] ?? "");
      if (!node || !indices) return;
      result = element(node, indices);
      if (!result) return;
      prefix = result.path + ".";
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
    parentOf: (instance) => parents.get(instance),
    effectiveProperty(instance, name) {
      if (owners.get(instance) === map && Object.hasOwn(instance.properties, name))
        return instance.properties[name];
    },
  };
  for (const root of roots) register(root);
  return Object.freeze(map);
}

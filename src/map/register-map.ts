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
export function createMap({ complete, roots }: MapInput): RegisterMap {
  return adoptMap({ complete, roots: deepFreeze(roots.map(unownedTree)) });
}
/** Built on first use, because many maps are only walked. */
class Index {
  private readonly parents = new Map<Instance, Instance>();
  private readonly paths = new Map<string, Instance>();
  constructor(roots: readonly Instance[]) {
    for (const root of roots) this.add(root);
  }
  add(node: Instance, parent?: Instance) {
    if (parent) this.parents.set(node, parent);
    this.paths.set(node.path, node);
    for (const child of node.children) this.add(child, node);
  }
  parentOf(node: Instance) {
    return this.parents.get(node);
  }
  at(path: string) {
    return this.paths.get(path);
  }
}
/** Builds a map around deeply frozen trees that belong to no other map. */
export function adoptMap(input: MapInput): RegisterMap {
  const { roots } = input;
  let built: Index | undefined;
  const index = () => (built ??= new Index(roots));
  function own(node: Instance) {
    owners.set(node, map);
    for (const child of node.children) own(child);
  }
  function element(node: Instance, indices: readonly bigint[]) {
    if (!indices.length) return node;
    const path = node.path + indices.map((i) => `[${i}]`).join("");
    const cached = index().at(path);
    if (cached) return cached;
    const result = elementOf(node, indices);
    if (!result) return;
    own(result);
    index().add(result, index().parentOf(node));
    return result;
  }
  function find(path: string): Instance | undefined {
    const exact = index().at(path);
    if (exact) return exact;
    let prefix = "",
      result: Instance | undefined;
    for (const part of path.split(".")) {
      const match = /^([A-Za-z_][A-Za-z_0-9$]*)((?:\[\d+\])*)$/u.exec(part);
      if (!match) return;
      const node = index().at(prefix + match[1]);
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
    parentOf: (instance) => index().parentOf(instance),
    effectiveProperty(instance, name) {
      if (owners.get(instance) === map && Object.hasOwn(instance.properties, name))
        return instance.properties[name];
    },
  };
  for (const root of roots) own(root);
  return Object.freeze(map);
}

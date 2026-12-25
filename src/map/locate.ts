import { named } from "../source/index.js";
import type { Instance } from "./types.js";
import { indicesOf } from "./elements.js";

/** One name of a path, with the indices after it. */
export function stepOf(part: string) {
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
/** Finds where an instance is in the trees of a map. */
export function locator(
  roots: readonly Instance[],
  {
    find,
    element,
  }: {
    readonly find: (path: string) => Instance | undefined;
    readonly element: (node: Instance, indices: readonly bigint[]) => Instance | undefined;
  },
) {
  let last: Found | undefined;
  /** In a walk, the last instance is the container of the next one, or is in the same one. */
  function containerAt(path: string) {
    if (last?.own.path === path) return last.own;
    return last?.parent?.path === path ? last.parent : find(path);
  }
  /** Finds an instance itself, because an incomplete map can have two with one path. */
  function locateNew(instance: Instance): Found | undefined {
    const { path } = instance,
      outer = path.slice(0, Math.max(0, path.lastIndexOf(".")));
    if (!path.includes("[")) {
      const parent = outer ? containerAt(outer) : undefined;
      if (named(parent ? parent.children : roots, instance.name) === instance)
        return { own: instance, declared: instance, parent };
    }
    const declared = find(path) === instance ? find(path.replaceAll(/\[\d+\]/gu, "")) : undefined;
    if (declared) return { own: instance, declared, parent: find(outer) };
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
  /** Remembers the last answer, because a caller asks for several places of each instance. */
  return function locate(instance: Instance): Found | undefined {
    if (last?.own !== instance) last = locateNew(instance);
    return last;
  };
}

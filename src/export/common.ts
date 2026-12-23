import { err } from "../source/index.js";
import type { AddressableInstance, RegisterMap } from "../map/index.js";
export interface ExportError {
  readonly code: "export.incomplete-map" | "export.range";
  readonly message: string;
}
export const incomplete = () =>
  err({
    code: "export.incomplete-map",
    message: "Export requires a complete register map.",
  } as const);
export const hex = (n: bigint) => "0x" + n.toString(16);
export function sorted(map: RegisterMap) {
  const items: AddressableInstance[] = [];
  for (const n of map.walk()) if ("address" in n) items.push(n);
  return items.sort((a, b) => {
    if (a.address !== b.address) return Number(a.address - b.address);
    if (a.path === b.path) return 0;
    return a.path < b.path ? -1 : 1;
  });
}

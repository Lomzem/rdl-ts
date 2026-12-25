import type { SourceRange } from "../source/index.js";

export type Chain = readonly SourceRange[];
/** Gives the same array for the same history, so that others can compare histories by identity. */
export class Chains {
  private readonly longer = new Map<Chain, Map<string, Chain>>();
  extend(chain: Chain, links: readonly SourceRange[]): Chain {
    const known = this.longer.get(chain) ?? new Map<string, Chain>();
    this.longer.set(chain, known);
    const key = links.map(({ documentId, start, end }) => `${start} ${end} ${documentId}`).join();
    const next = known.get(key) ?? [...chain, ...links];
    known.set(key, next);
    return next;
  }
}

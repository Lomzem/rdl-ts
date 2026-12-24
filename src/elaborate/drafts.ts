import type { Draft } from "./types.js";

/** Every instance, by path. A later instance replaces an earlier one that has the same path. */
export class Drafts {
  private readonly created: Draft[] = [];
  private readonly byPath = new Map<string, Draft>();
  private indexed = 0;
  private ambiguous = false;
  add(draft: Draft) {
    this.created.push(draft);
  }
  markAmbiguous() {
    this.ambiguous = true;
  }
  /** Indexes on demand: most sources never look up a path, and joining long paths is slow. */
  get(path: string) {
    for (; this.indexed < this.created.length; this.indexed++) {
      const draft = this.created[this.indexed];
      if (draft) this.byPath.set(draft.path, draft);
    }
    return this.byPath.get(path);
  }
  values(): Iterable<Draft> {
    if (!this.ambiguous) return this.created;
    this.get("");
    return this.byPath.values();
  }
}

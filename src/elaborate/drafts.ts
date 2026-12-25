import type { Draft } from "./types.js";

/** Every instance. A later instance replaces an earlier one that has the same path. */
export class Drafts {
  private readonly created: Draft[] = [];
  private readonly roots = new Map<string, Draft>();
  private ambiguous = false;
  add(draft: Draft) {
    this.created.push(draft);
    if (draft.parent) draft.parent.scope.setDraft(draft);
    else this.roots.set(draft.name, draft);
  }
  markAmbiguous() {
    this.ambiguous = true;
  }
  /** Finds an instance by name. A table of whole paths would repeat each long name many times. */
  child(outer: Draft | undefined, name: string) {
    return outer ? outer.scope.name(name)?.draft : this.roots.get(name);
  }
  values(): Iterable<Draft> {
    return this.ambiguous ? this.created.filter((draft) => this.isReachable(draft)) : this.created;
  }
  private isReachable(draft: Draft): boolean {
    const { parent, name } = draft;
    return this.child(parent, name) === draft && (!parent || this.isReachable(parent));
  }
}

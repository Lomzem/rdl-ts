import type { Diagnostic, SourceRange } from "../source/index.js";
const NONE: readonly Diagnostic[] = Object.freeze([]);
export class Issues {
  private readonly sorted: Diagnostic[];
  constructor(diagnostics: readonly Diagnostic[]) {
    this.sorted = diagnostics.slice().sort((a, b) => (a.range?.start ?? 0) - (b.range?.start ?? 0));
  }
  private first({ start }: SourceRange) {
    let low = 0,
      high = this.sorted.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if ((this.sorted[mid]?.range?.start ?? 0) < start) low = mid + 1;
      else high = mid;
    }
    return low;
  }
  within(range: SourceRange): readonly Diagnostic[] {
    if (!this.sorted.length) return NONE;
    const result: Diagnostic[] = [];
    for (let i = this.first(range); i < this.sorted.length; i++) {
      const d = this.sorted[i];
      if (!d?.range || d.range.start >= range.end) break;
      result.push(d);
    }
    return result;
  }
  any(range: SourceRange): boolean {
    if (!this.sorted.length) return false;
    const nearest = this.sorted[this.first(range)]?.range;
    return nearest !== undefined && nearest.start < range.end;
  }
}

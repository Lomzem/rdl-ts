export class Random {
  constructor(private state: number) {
    for (let i = 0; i < 8; i++) this.below(2);
  }
  below(limit: number) {
    this.state = (this.state * 1103515245 + 12345) % 2147483648;
    return Math.floor(this.state / 65536) % limit;
  }
  pick<T>(items: readonly T[]) {
    return items[this.below(items.length)];
  }
  chance(oneIn: number) {
    return this.below(oneIn) === 0;
  }
  shuffle<T>(items: readonly T[]) {
    return items
      .map((item) => ({ item, key: this.below(32768) }))
      .sort((a, b) => a.key - b.key)
      .map(({ item }) => item);
  }
}

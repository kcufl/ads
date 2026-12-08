export class Semaphore {
  private current = 0;
  private readonly waiters: (() => void)[] = [];

  constructor(private readonly maxConcurrency: number) {}

  public async acquire(): Promise<() => void> {
    if (this.current < this.maxConcurrency) {
      this.current++;
      return this.createRelease();
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    this.current++;
    return this.createRelease();
  }

  public get activeCount(): number {
    return this.current;
  }

  public get waitingCount(): number {
    return this.waiters.length;
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.current = Math.max(0, this.current - 1);
      const next = this.waiters.shift();
      if (next) next();
    };
  }
}

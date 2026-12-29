export class CoalescingSaveQueue {
  private active: Promise<void> | null = null;
  private pending = false;

  constructor(private readonly runOnce: () => Promise<void>) {}

  get isActive(): boolean {
    return this.active !== null;
  }

  markPending(): void {
    if (this.active) this.pending = true;
  }

  run(): Promise<void> {
    if (this.active) {
      this.pending = true;
      return this.active;
    }
    const execution = this.drain();
    this.active = execution;
    const clear = (): void => {
      if (this.active === execution) this.active = null;
    };
    void execution.then(clear, clear);
    return execution;
  }

  private async drain(): Promise<void> {
    do {
      this.pending = false;
      await this.runOnce();
    } while (this.pending);
  }
}

import type { Redis } from "ioredis";
import type { ClickEvent } from "./click-event";
import { addClick, type ClickPublisher } from "./click-publisher";
import type { ClickWorker } from "./click-worker";

/** Keeps the process running until the task ends, without delaying the response. */
export type RunInBackground = (task: Promise<unknown>) => void;

/**
 * For hosts without a permanent worker, such as Vercel. Every redirect adds its
 * click to the stream and then empties the stream in the background.
 * Clicks that fail stay in the stream for the next redirect or the daily job.
 */
export class BackgroundClicks implements ClickPublisher {
  private active: Promise<void> | undefined;
  private next: Promise<void> | undefined;

  constructor(
    private readonly redis: Redis,
    private readonly worker: Pick<ClickWorker, "drain">,
    private readonly runInBackground: RunInBackground,
    private readonly onError: (error: unknown) => void,
  ) {}

  publish(event: ClickEvent): void {
    // The connection may have died while the host paused this process, so try
    // twice. A duplicate is harmless: PostgreSQL counts each event ID once.
    const task = addClick(this.redis, event)
      .catch(() => addClick(this.redis, event))
      .then(() => this.drain())
      .catch(this.onError);
    this.runInBackground(task);
  }

  /** Clicks that arrive during a run share one further run. */
  drain(): Promise<void> {
    if (!this.active) {
      this.active = this.worker.drain().finally(() => (this.active = undefined));
      return this.active;
    }
    this.next ??= this.active
      .catch(() => undefined)
      .then(() => {
        this.next = undefined;
        return this.drain();
      });
    return this.next;
  }
}

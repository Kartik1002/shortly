import type { Redis } from "ioredis";
import { CLICK_STREAM, type ClickEvent } from "./click-event";

/** Never throws and never makes the caller wait. */
export interface ClickPublisher {
  publish(event: ClickEvent): void;
}

export const noClickPublisher: ClickPublisher = { publish: () => undefined };

/** Protects Redis memory if no worker runs for a long time. */
const MAX_STREAM_LENGTH = 1_000_000;

export class RedisClickPublisher implements ClickPublisher {
  constructor(
    private readonly redis: Redis,
    private readonly onError: (error: unknown) => void,
  ) {}

  publish(event: ClickEvent): void {
    // Not awaited on purpose. If Redis is down this click is lost, but the
    // visitor has already been redirected.
    this.redis
      .xadd(CLICK_STREAM, "MAXLEN", "~", MAX_STREAM_LENGTH, "*", "event", JSON.stringify(event))
      .catch(this.onError);
  }
}

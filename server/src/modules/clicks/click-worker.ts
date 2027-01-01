import { setTimeout as delay } from "node:timers/promises";
import type { ClickEventRepository, NewClickEvent } from "@shortly/database";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { CLICK_GROUP, CLICK_STREAM, clickEventSchema, DEAD_LETTER_STREAM } from "./click-event";

export interface ClickWorkerOptions {
  /** A connection of its own: waiting for messages blocks it. */
  redis: Redis;
  events: ClickEventRepository;
  isDatabaseUp(): Promise<boolean>;
  logger: Logger;
  /** Unique per running worker. */
  consumer: string;
  batchSize?: number;
  /** After this many failed attempts an event becomes a dead letter. */
  maxAttempts?: number;
  /** Wait before the second attempt. Doubles with every further attempt. */
  retryDelayMs?: number;
  /** How long to wait for new messages. 0 means not at all. */
  blockMs?: number;
}

interface Message {
  id: string;
  payload: string;
  attempt: number;
}
type StreamEntry = [id: string, fields: string[] | null];

const MAX_DEAD_LETTERS = 10_000;

/**
 * Moves clicks from the Redis Stream to PostgreSQL, at least once.
 *
 * Redis remembers every delivered message until it is acknowledged, and we
 * acknowledge only after PostgreSQL has committed. A crash in between causes a
 * second delivery, which the event ID makes harmless.
 */
export class ClickWorker {
  private readonly options: Required<ClickWorkerOptions>;
  private stopping = false;

  constructor(options: ClickWorkerOptions) {
    this.options = { batchSize: 500, maxAttempts: 5, retryDelayMs: 5_000, blockMs: 1_000, ...options };
  }

  /** Runs until `stop()` and finishes the current batch first. */
  async run(): Promise<void> {
    const { logger, isDatabaseUp } = this.options;
    let ready = false;
    while (!this.stopping) {
      try {
        if (!ready) {
          await this.createGroup();
          // Reading during an outage would only use up attempts.
          ready = await isDatabaseUp();
          if (!ready) await delay(1_000);
          continue;
        }
        ready = await this.runOnce();
      } catch (error) {
        logger.error({ err: error }, "Click worker failed; trying again");
        ready = false;
        await delay(1_000);
      }
    }
  }

  stop(): void {
    this.stopping = true;
  }

  async createGroup(): Promise<void> {
    try {
      await this.options.redis.xgroup("CREATE", CLICK_STREAM, CLICK_GROUP, "0", "MKSTREAM");
    } catch (error) {
      if (!(error instanceof Error && error.message.startsWith("BUSYGROUP"))) throw error;
    }
  }

  /** Handles due retries, then new messages. Returns false if PostgreSQL is down. */
  async runOnce(): Promise<boolean> {
    return (await this.process(await this.claimRetries())) && (await this.process(await this.readNew()));
  }

  /** Empties the stream once instead of waiting for more. Retries that are not due yet stay. */
  async drain(): Promise<void> {
    await this.createGroup();
    for (let more = true; more; ) {
      if (!(await this.process(await this.claimRetries()))) return;
      const messages = await this.readNew();
      if (!(await this.process(messages))) return;
      more = messages.length === this.options.batchSize;
    }
  }

  private async readNew(): Promise<Message[]> {
    const { redis, consumer, batchSize, blockMs } = this.options;
    // For Redis, "BLOCK 0" means waiting for ever.
    const reply = (await (blockMs > 0
      ? redis.xreadgroup("GROUP", CLICK_GROUP, consumer, "COUNT", batchSize, "BLOCK", blockMs, "STREAMS", CLICK_STREAM, ">")
      : redis.xreadgroup("GROUP", CLICK_GROUP, consumer, "COUNT", batchSize, "STREAMS", CLICK_STREAM, ">")
    )) as Array<[stream: string, entries: StreamEntry[]]> | null;
    return toMessages(reply?.[0]?.[1] ?? [], () => 1);
  }

  /** Includes messages of workers that crashed before acknowledging them. */
  private async claimRetries(): Promise<Message[]> {
    const { redis, consumer, batchSize, retryDelayMs } = this.options;
    const pending = (await redis.xpending(
      CLICK_STREAM, CLICK_GROUP, "IDLE", retryDelayMs, "-", "+", batchSize,
    )) as Array<[id: string, consumer: string, idleMs: number, deliveries: number]>;
    const due = pending.filter(([, , idle, deliveries]) => idle >= retryDelayMs * 2 ** (deliveries - 1));
    if (due.length === 0) return [];

    const deliveries = new Map(due.map(([id, , , count]) => [id, count]));
    // The minimum idle time lets only one worker claim each message.
    const claimed = (await redis.xclaim(
      CLICK_STREAM, CLICK_GROUP, consumer, retryDelayMs, ...deliveries.keys(),
    )) as StreamEntry[];
    return toMessages(claimed, (id) => (deliveries.get(id) ?? 0) + 1);
  }

  private async process(messages: Message[]): Promise<boolean> {
    const valid: Array<{ message: Message; event: NewClickEvent }> = [];
    for (const message of messages) {
      const event = parse(message.payload);
      if (event) valid.push({ message, event });
      else await this.deadLetter(message, "Invalid event"); // Retrying cannot help.
    }
    if (valid.length === 0) return true;

    try {
      await this.options.events.record(valid.map(({ event }) => event));
      await this.acknowledge(valid.map(({ message }) => message.id));
      return true;
    } catch (error) {
      if (!(await this.options.isDatabaseUp())) return false;
      this.options.logger.warn({ err: error, size: valid.length }, "Batch failed; trying events one by one");
    }

    // One bad event must not hold back the others in its batch.
    for (const { message, event } of valid) {
      try {
        await this.options.events.record([event]);
        await this.acknowledge([message.id]);
      } catch (error) {
        if (!(await this.options.isDatabaseUp())) return false;
        if (message.attempt >= this.options.maxAttempts) {
          await this.deadLetter(message, error instanceof Error ? error.name : "Unknown error");
        }
        // Otherwise it stays pending and claimRetries() finds it later.
      }
    }
    return true;
  }

  private async acknowledge(ids: string[]): Promise<void> {
    // Deleting keeps the stream short. There is only one consumer group.
    await exec(this.options.redis.multi().xack(CLICK_STREAM, CLICK_GROUP, ...ids).xdel(CLICK_STREAM, ...ids));
  }

  private async deadLetter({ id, payload, attempt }: Message, reason: string): Promise<void> {
    this.options.logger.error({ messageId: id, attempt, reason }, "Click moved to the dead-letter stream");
    // MULTI: the message is never in both streams, and never in neither.
    await exec(
      this.options.redis
        .multi()
        .xadd(DEAD_LETTER_STREAM, "MAXLEN", "~", MAX_DEAD_LETTERS, "*",
          "event", payload, "reason", reason, "attempts", attempt, "failedAt", new Date().toISOString())
        .xack(CLICK_STREAM, CLICK_GROUP, id)
        .xdel(CLICK_STREAM, id),
    );
  }
}

/** Puts dead letters back into the main stream, for example after a bug fix. */
export async function replayDeadLetters(redis: Redis): Promise<number> {
  const entries = await redis.xrange(DEAD_LETTER_STREAM, "-", "+");
  for (const [id, fields] of entries) {
    await exec(
      redis.multi().xadd(CLICK_STREAM, "*", "event", field(fields, "event")).xdel(DEAD_LETTER_STREAM, id),
    );
  }
  return entries.length;
}

function parse(payload: string): NewClickEvent | null {
  try {
    const event = clickEventSchema.parse(JSON.parse(payload));
    return { ...event, occurredAt: new Date(event.occurredAt) };
  } catch {
    return null;
  }
}

function toMessages(entries: StreamEntry[], attemptOf: (id: string) => number): Message[] {
  return entries.map(([id, fields]) => ({ id, payload: field(fields ?? [], "event"), attempt: attemptOf(id) }));
}

function field(fields: string[], name: string): string {
  const index = fields.indexOf(name);
  return index % 2 === 0 ? (fields[index + 1] ?? "") : "";
}

/** ioredis reports errors inside a transaction as values, not exceptions. */
async function exec(transaction: ReturnType<Redis["multi"]>): Promise<void> {
  const results = await transaction.exec();
  const failed = results?.find(([error]) => error);
  if (!results || failed) throw failed?.[0] ?? new Error("Redis transaction was discarded");
}

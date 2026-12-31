import { FF1 } from "@noble/ciphers/ff1";
import { BASE62_RADIX, codeSpace, encodeDigits, toBase62Digits } from "./base62";
import { assertCodeLength, DEFAULT_CODE_LENGTH, type ShortCodeGenerator } from "./short-code-generator";

export interface IdRangeStore {
  /** Durably reserves `size` IDs, never reserved before, and returns the first. */
  lease(size: number): Promise<bigint>;
}

export interface LeasedRangeOptions {
  store: IdRangeStore;
  /** AES key: 16, 24 or 32 bytes. Keep it secret and stable. */
  key: Uint8Array;
  blockSize?: number;
  length?: number;
}

/**
 * PROTOTYPE. Takes IDs from a leased block, then scrambles them with FF1
 * (NIST SP 800-38G), a keyed one-to-one mapping over fixed-length digit strings.
 *
 * FF1 hides the order of IDs. It is not access control: a private link still
 * needs an authorization check. A crash wastes the rest of the block, by design.
 */
export class LeasedRangeIdGenerator implements ShortCodeGenerator {
  private readonly store: IdRangeStore;
  private readonly blockSize: number;
  private readonly length: number;
  private readonly cipher: ReturnType<typeof FF1>;
  private next = 0n;
  private end = 0n;
  private refill: Promise<void> | undefined;

  constructor({ store, key, blockSize = 1_000, length = DEFAULT_CODE_LENGTH }: LeasedRangeOptions) {
    // FF1 is weak on tiny domains; NIST's draft revision asks for at least one
    // million values. 62^4 would pass, and 6 keeps both strategies consistent.
    assertCodeLength(length, 6);
    if (!Number.isSafeInteger(blockSize) || blockSize < 1) {
      throw new RangeError("blockSize must be a positive integer");
    }
    if (![16, 24, 32].includes(key.length)) {
      throw new RangeError("key must be 16, 24 or 32 bytes");
    }
    this.store = store;
    this.blockSize = blockSize;
    this.length = length;
    this.cipher = FF1(BASE62_RADIX, key);
  }

  async generate(): Promise<string> {
    // A loop, because other callers may drain the new block before we resume.
    while (this.next >= this.end) await this.refillOnce();
    const id = this.next++;
    return encodeDigits(this.cipher.encrypt(toBase62Digits(id, this.length)));
  }

  /** Callers that find the block empty share one lease instead of taking one each. */
  private refillOnce(): Promise<void> {
    this.refill ??= this.leaseBlock().finally(() => {
      this.refill = undefined;
    });
    return this.refill;
  }

  private async leaseBlock(): Promise<void> {
    const start = await this.store.lease(this.blockSize);
    const end = start + BigInt(this.blockSize);
    if (end > codeSpace(this.length)) {
      throw new RangeError(`ID space for ${this.length}-character codes is used up`);
    }
    this.next = start;
    this.end = end;
  }
}

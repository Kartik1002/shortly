import { randomInt } from "node:crypto";
import { BASE62_RADIX, encodeDigits } from "./base62";
import { assertCodeLength, DEFAULT_CODE_LENGTH, type ShortCodeGenerator } from "./short-code-generator";

/** Independent random characters from the operating system's secure generator. */
export class SecureRandomBase62Generator implements ShortCodeGenerator {
  private readonly length: number;

  constructor({ length = DEFAULT_CODE_LENGTH }: { length?: number } = {}) {
    assertCodeLength(length, 6);
    this.length = length;
  }

  async generate(): Promise<string> {
    // randomInt is unbiased. `randomByte % 62` is not: 256 is not a multiple of
    // 62, so the first 8 characters of the alphabet would appear more often.
    return encodeDigits(Array.from({ length: this.length }, () => randomInt(BASE62_RADIX)));
  }
}

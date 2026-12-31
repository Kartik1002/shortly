/**
 * Produces candidate short codes.
 *
 * A candidate is NOT guaranteed to be free. Only the database's
 * (domain_id, short_code) primary key decides that.
 */
export interface ShortCodeGenerator {
  generate(): Promise<string>;
}

export const DEFAULT_CODE_LENGTH = 7;

/** The upper bound matches the short_code column, VARCHAR(32). */
export function assertCodeLength(length: number, min: number): void {
  if (!Number.isInteger(length) || length < min || length > 32) {
    throw new RangeError(`Short code length must be an integer from ${min} to 32`);
  }
}

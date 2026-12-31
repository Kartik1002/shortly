export const BASE62_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export const BASE62_RADIX = 62;

/** Splits a number into exactly `length` base-62 digits, most significant first. */
export function toBase62Digits(value: bigint, length: number): number[] {
  if (value < 0n || value >= codeSpace(length)) {
    throw new RangeError(`Value does not fit in ${length} base62 characters`);
  }
  const digits = new Array<number>(length);
  let rest = value;
  for (let i = length - 1; i >= 0; i--) {
    digits[i] = Number(rest % 62n);
    rest /= 62n;
  }
  return digits;
}

export function encodeDigits(digits: readonly number[]): string {
  return digits.map((digit) => BASE62_ALPHABET.charAt(digit)).join("");
}

/** Number of different codes with exactly `length` characters. */
export function codeSpace(length: number): bigint {
  return 62n ** BigInt(length);
}

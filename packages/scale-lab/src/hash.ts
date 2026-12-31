/**
 * 32-bit FNV-1a followed by MurmurHash3's finalizer. Both are published,
 * non-cryptographic functions. FNV-1a alone spreads similar strings poorly.
 */
export function hash32(text: string): number {
  return mix(fnv1a(text));
}

export function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  }
  return hash >>> 0;
}

function mix(value: number): number {
  let h = value;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * Fake short codes. The same seed always gives the same list, so every result
 * can be reproduced. Never use this for real codes: it is predictable.
 */
export function syntheticCodes(count: number, seed: number): string[] {
  let state = seed >>> 0;
  const random = () => {
    // mulberry32, a small public-domain generator.
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  const codes = new Set<string>();
  while (codes.size < count) {
    let code = "";
    for (let i = 0; i < 7; i++) code += ALPHABET[random() % 62];
    codes.add(code);
  }
  return [...codes];
}

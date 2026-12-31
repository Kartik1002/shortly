import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// scrypt ships with Node, so no native package has to be bundled. OWASP lists
// these settings as equivalent to N=2^17, p=1, but they need only 32 MB.
const COST = { log2N: 15, r: 8, p: 3 };
const KEY_LENGTH = 32;

function derive(password: string, salt: Buffer, { log2N, r, p }: typeof COST): Promise<Buffer> {
  const N = 2 ** log2N;
  return new Promise((resolve, reject) => {
    // NFKC: the same password typed on different keyboards gives the same bytes.
    scrypt(password.normalize("NFKC"), salt, KEY_LENGTH, { N, r, p, maxmem: 256 * N * r }, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

/** Stores the cost next to the hash, so it can be raised later. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, COST);
  return ["scrypt", COST.log2N, COST.r, COST.p, salt.toString("base64"), key.toString("base64")].join("$");
}

let decoy: Promise<string> | undefined;

/**
 * Without a stored hash the same work is done anyway. Otherwise a fast answer
 * would reveal that an email address has no account.
 */
export async function verifyPassword(password: string, stored: string | undefined): Promise<boolean> {
  const usable = stored?.startsWith("scrypt$") ? stored : undefined;
  const [, log2N, r, p, salt = "", hash = ""] = (
    usable ?? (await (decoy ??= hashPassword(randomBytes(16).toString("hex"))))
  ).split("$");
  const key = await derive(password, Buffer.from(salt, "base64"), {
    log2N: Number(log2N), r: Number(r), p: Number(p),
  });
  return timingSafeEqual(key, Buffer.from(hash, "base64")) && usable !== undefined;
}

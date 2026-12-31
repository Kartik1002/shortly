/** The generator itself failed, for example because no ID range could be leased. */
export class ShortCodeGenerationError extends Error {
  override readonly name = "ShortCodeGenerationError";

  constructor(cause: unknown) {
    super("Could not generate a short code", { cause });
  }
}

/** Every attempt collided. Repeated occurrences mean the code space is filling up. */
export class ShortCodeExhaustedError extends Error {
  override readonly name = "ShortCodeExhaustedError";

  constructor(readonly attempts: number) {
    super(`No free short code found after ${attempts} attempts`);
  }
}

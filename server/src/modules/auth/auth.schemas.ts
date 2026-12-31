import { z } from "zod";

const email = z.string().trim().toLowerCase().max(320).pipe(z.email("Enter a valid email address"));

export const registerSchema = z.strictObject({
  email,
  // Length matters more than symbols. The maximum limits hashing work.
  password: z.string().min(12, "Use at least 12 characters").max(128),
});

/** Not the registration rules: older passwords must keep working. */
export const loginSchema = z.strictObject({ email, password: z.string().min(1).max(128) });

export type Credentials = z.output<typeof registerSchema>;

import { Prisma } from "./generated/prisma/client";

/** Server unreachable, connection lost, no free connection, or transaction timed out. */
const UNAVAILABLE_CODES = new Set(["P1001", "P1002", "P1008", "P1017", "P2024", "P2028", "P2037"]);
const UNAVAILABLE_KINDS = new Set([
  "DatabaseNotReachable", "ConnectionClosed", "SocketTimeout", "TooManyConnections",
]);
/** The pg pool throws plain errors without a code when a connection takes too long. */
const POOL_TIMEOUT = /^(timeout exceeded when trying to connect|Connection terminated)/;

export function isDatabaseUnavailable(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientInitializationError) return true;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    // Raw queries always report P2010 and hide the reason in the metadata.
    return UNAVAILABLE_CODES.has(error.code) || UNAVAILABLE_KINDS.has(driverCause(error)?.kind ?? "");
  }
  return error instanceof Error && POOL_TIMEOUT.test(error.message);
}

export function isForeignKeyViolation(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  return error.code === "P2003" || driverCause(error)?.originalCode === "23503";
}

function driverCause(
  error: Prisma.PrismaClientKnownRequestError,
): { kind?: string; originalCode?: string } | undefined {
  const adapterError = error.meta?.driverAdapterError as { cause?: { kind?: string } } | undefined;
  return adapterError?.cause;
}

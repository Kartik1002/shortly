import { isDatabaseUnavailable } from "@shortly/database";
import type { ErrorRequestHandler, RequestHandler } from "express";
import { z, ZodError } from "zod";
import { AppError } from "../shared/errors";

export const notFoundHandler: RequestHandler = () => {
  throw new AppError(404, "NOT_FOUND", "Route not found");
};

/** Turns every error into the same JSON shape. Unknown errors reveal nothing. */
export const errorHandler: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (res.headersSent) return next(error);
  const known = toAppError(error);
  if (!known || known.status === 503) req.log.error({ err: error }, "Request failed");
  const { status, code, message, details } =
    known ?? new AppError(500, "INTERNAL_ERROR", "Something went wrong");
  res.status(status).json({ error: { code, message, details, requestId: req.id } });
};

function toAppError(error: unknown): AppError | undefined {
  if (error instanceof AppError) return error;
  if (error instanceof ZodError) {
    return new AppError(400, "VALIDATION_ERROR", "The request is invalid", z.flattenError(error));
  }
  if (isDatabaseUnavailable(error)) {
    return new AppError(503, "SERVICE_UNAVAILABLE", "The service is temporarily unavailable");
  }
  // Errors from Express itself, such as malformed JSON or an oversized body.
  if (error instanceof Error && "status" in error && "expose" in error && error.expose === true) {
    return new AppError(Number(error.status), "BAD_REQUEST", "The request body could not be read");
  }
  return undefined;
}

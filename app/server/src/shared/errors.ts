/** An expected failure with a response that is safe to show to the client. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const unauthorized = () =>
  new AppError(401, "UNAUTHORIZED", "A valid access token is required");
export const forbidden = () =>
  new AppError(403, "FORBIDDEN", "You do not have access to this resource");
export const urlNotFound = () => new AppError(404, "URL_NOT_FOUND", "Short URL not found");
export const urlGone = () => new AppError(410, "URL_GONE", "This short URL is no longer available");

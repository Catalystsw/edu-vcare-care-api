// The single error type services throw. `code` is the stable, machine-readable
// name that appears in the platform error envelope (CLAUDE.md §15); `message`
// is human-readable and defaults to the code.
//
//   export const SlotUnavailableError = new AppError('SlotUnavailable', 409);
//
export class AppError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly isOperational: boolean;

  constructor(code: string, statusCode = 500, message?: string, isOperational = true) {
    super(message ?? code);
    this.code = code;
    this.statusCode = statusCode;
    this.isOperational = isOperational;
    Error.captureStackTrace(this, this.constructor);
  }
}

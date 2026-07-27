import type {NextFunction, Request, Response} from 'express';
import {logger} from '../logger/logger';
import {AppError} from './AppError';

// Terminal middleware — mounted LAST. Emits the one platform error envelope:
//   { success: false, error: { code, message, correlationId } }
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  const isApp = err instanceof AppError;
  const statusCode = isApp ? err.statusCode : 500;
  const operational = isApp ? err.isOperational : false;
  const code = isApp ? err.code : 'InternalError';
  const message = isApp && operational ? err.message : 'Something went wrong';

  logger.error(isApp ? err.message : 'Unhandled error', {
    code,
    statusCode,
    operational,
    stack: err instanceof Error ? err.stack : undefined,
    correlationId: req.correlationId,
    method: req.method,
    path: req.originalUrl,
  });

  res.status(statusCode).json({
    success: false,
    error: {
      code,
      message,
      correlationId: req.correlationId,
    },
  });
}

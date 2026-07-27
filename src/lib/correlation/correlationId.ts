import type {NextFunction, Request, Response} from 'express';
import {v4 as uuidv4} from 'uuid';

const HEADER = 'x-correlation-id';

// Assign a correlation id from the inbound header (if present) or a fresh uuid,
// and echo it back so a request is traceable end-to-end and across services
// (CLAUDE.md §8). The same value is propagated on outbound Identity calls.
export function correlationId(req: Request, res: Response, next: NextFunction) {
  const incoming = req.header(HEADER);
  const id = incoming && incoming.trim().length > 0 ? incoming.trim() : uuidv4();
  req.correlationId = id;
  res.setHeader('X-CorrelationId', id);
  next();
}

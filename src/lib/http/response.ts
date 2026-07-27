import type {Response} from 'express';
import type {PaginationMeta} from './pagination/cursor-pagination';

// Success envelope (CLAUDE.md §15): { success: true, data, meta? }.
export function sendSuccess<T>(res: Response, data: T, statusCode = 200, meta?: unknown): void {
  const body: {success: true; data: T; meta?: unknown} = {success: true, data};
  if (meta !== undefined) body.meta = meta;
  res.status(statusCode).json(body);
}

// Paginated success envelope — always carries cursor pagination meta.
export function sendPaginated<T>(res: Response, data: T[], meta: PaginationMeta): void {
  res.status(200).json({success: true, data, meta});
}

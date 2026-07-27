import {plainToInstance} from 'class-transformer';
import {validate} from 'class-validator';
import {AppError} from '../error/AppError';

// Validate + transform a request body against a class-validator DTO.
// `whitelist` strips unknown properties; failures become a 400 ValidationError
// carrying the platform error envelope's stable `code`.
export async function validateBody<T extends object>(
  cls: new () => T,
  body: unknown,
): Promise<T> {
  const instance = plainToInstance(cls, body);
  const errors = await validate(instance, {whitelist: true, forbidUnknownValues: true});

  if (errors.length > 0) {
    const messages = errors.flatMap((e) => Object.values(e.constraints ?? {}));
    throw new AppError('ValidationError', 400, messages.join('; '));
  }
  return instance;
}

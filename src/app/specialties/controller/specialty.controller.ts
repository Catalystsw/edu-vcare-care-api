import type {NextFunction, Request, Response} from 'express';
import {inject, injectable} from 'tsyringe';
import {sendPaginated, sendSuccess} from '../../../lib/http/response';
import {validateBody} from '../../../lib/validation/validate';
import {SpecialtyCreateDto} from '../dto/specialty-create.dto';
import {SpecialtyQueryDto} from '../dto/specialty-query.dto';
import {SpecialtyResponseDto} from '../dto/specialty-response.dto';
import {SpecialtyUpdateDto} from '../dto/specialty-update.dto';
import type {SpecialtiesService} from '../service/specialty.service';
import {SPECIALTIES_TOKENS} from '../tokens';

// Specialties HTTP surface (spec §3). Arrow-function methods (CLAUDE.md §5.6): validate → call
// service → map to response DTO → sendSuccess/sendPaginated; catch → next(err). Auth
// (authenticate + restrictTo('admin')) and idempotency are wired by the route middleware; the
// public list carries no guard. `{id}` path params are resource public_ids (spec §3.3).
@injectable()
export class SpecialtiesController {
  constructor(
    @inject(SPECIALTIES_TOKENS.SpecialtiesService) private readonly service: SpecialtiesService,
  ) {}

  // GET /specialties — public, cursor-paginated catalog.
  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = await validateBody(SpecialtyQueryDto, req.query);
      const page = await this.service.list(query);
      sendPaginated(res, page.data.map(SpecialtyResponseDto.from), page.meta);
    } catch (err) {
      next(err);
    }
  };

  // POST /specialties — admin, idempotent. 201 with the created specialty.
  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(SpecialtyCreateDto, req.body);
      const specialty = await this.service.create(dto);
      sendSuccess(res, SpecialtyResponseDto.from(specialty), 201);
    } catch (err) {
      next(err);
    }
  };

  // PATCH /specialties/{id} — admin, idempotent. Partial update (slug is immutable).
  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(SpecialtyUpdateDto, req.body);
      const specialty = await this.service.update(String(req.params.id), dto);
      sendSuccess(res, SpecialtyResponseDto.from(specialty));
    } catch (err) {
      next(err);
    }
  };
}

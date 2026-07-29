import type {NextFunction, Request, Response} from 'express';
import {inject, injectable} from 'tsyringe';
import {sendPaginated, sendSuccess} from '../../../lib/http/response';
import {validateBody} from '../../../lib/validation/validate';
import {HelpArticleCreateDto} from '../dto/help-article-create.dto';
import {HelpArticleQueryDto} from '../dto/help-article-query.dto';
import {HelpArticleResponseDto} from '../dto/help-article-response.dto';
import {HelpArticleUpdateDto} from '../dto/help-article-update.dto';
import type {HelpArticleService} from '../service/help-article.service';
import {HELP_TOKENS} from '../tokens';

// Help HTTP surface (spec §3). Arrow-function methods (CLAUDE.md §5.6): validate → call
// service → map to response DTO → sendSuccess/sendPaginated; catch → next(err). Auth
// (authenticate + restrictTo('admin')) and idempotency are wired by the route middleware.
@injectable()
export class HelpArticleController {
  constructor(
    @inject(HELP_TOKENS.HelpArticleService) private readonly service: HelpArticleService,
  ) {}

  // GET /help-articles — public, published-only, cursor-paginated.
  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = await validateBody(HelpArticleQueryDto, req.query);
      const page = await this.service.listPublic(query);
      sendPaginated(res, page.data.map(HelpArticleResponseDto.from), page.meta);
    } catch (err) {
      next(err);
    }
  };

  // POST /help-articles — admin, idempotent. 201 with the created article.
  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(HelpArticleCreateDto, req.body);
      const article = await this.service.create(dto);
      sendSuccess(res, HelpArticleResponseDto.from(article), 201);
    } catch (err) {
      next(err);
    }
  };

  // GET /help-articles/{id} — public detail by public_id; 404 unless published + live.
  getOne = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const article = await this.service.getPublic(String(req.params.id));
      sendSuccess(res, HelpArticleResponseDto.from(article));
    } catch (err) {
      next(err);
    }
  };

  // PATCH /help-articles/{id} — admin, idempotent. Partial update / publish toggle.
  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(HelpArticleUpdateDto, req.body);
      const article = await this.service.update(String(req.params.id), dto);
      sendSuccess(res, HelpArticleResponseDto.from(article));
    } catch (err) {
      next(err);
    }
  };

  // DELETE /help-articles/{id} — admin, idempotent. Soft-delete → 204 No Content.
  remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.service.softDelete(String(req.params.id));
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  };
}

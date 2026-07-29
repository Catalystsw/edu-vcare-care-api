import type {NextFunction, Request, Response} from 'express';
import {inject, injectable} from 'tsyringe';
import {sendPaginated, sendSuccess} from '../../../lib/http/response';
import {validateBody} from '../../../lib/validation/validate';
import {DoctorSearchQueryDto} from '../dto/doctor-search-query.dto';
import {DoctorPublicDto} from '../dto/doctor-public-response.dto';
import {SlotListResponseDto} from '../dto/slot-response.dto';
import {SlotQueryDto} from '../dto/slot-query.dto';
import type {DoctorsDiscoveryService} from '../service/doctors-discovery.service';
import {DOCTORS_DISCOVERY_TOKENS} from '../tokens';

// Public discovery HTTP surface (spec §3). Arrow-function methods (CLAUDE.md §5.6): validate → call
// service → map to response DTO → sendSuccess/sendPaginated; catch → next(err). All three routes
// are public (no auth); `{id}` path params are doctor public_ids. Controllers return DTOs only —
// never entities, never the internal user_id/timezone (public shape, spec §6).
@injectable()
export class DoctorsDiscoveryController {
  constructor(
    @inject(DOCTORS_DISCOVERY_TOKENS.DoctorsDiscoveryService)
    private readonly discovery: DoctorsDiscoveryService,
  ) {}

  // GET /doctors — cursor-paginated public search.
  search = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = await validateBody(DoctorSearchQueryDto, req.query);
      const page = await this.discovery.search(query, req.correlationId);
      sendPaginated(
        res,
        page.data.map((v) => DoctorPublicDto.from(v.doctor, v.specialties, v.displayName)),
        page.meta,
      );
    } catch (err) {
      next(err);
    }
  };

  // GET /doctors/{id} — public detail (404 for an ineligible/missing doctor).
  getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const view = await this.discovery.getPublicDoctor(String(req.params.id), req.correlationId);
      sendSuccess(res, DoctorPublicDto.from(view.doctor, view.specialties, view.displayName));
    } catch (err) {
      next(err);
    }
  };

  // GET /doctors/{id}/slots — computed availability (UTC instants + tz meta).
  getSlots = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = await validateBody(SlotQueryDto, req.query);
      const computation = await this.discovery.getSlots(String(req.params.id), query);
      sendSuccess(res, SlotListResponseDto.from(computation));
    } catch (err) {
      next(err);
    }
  };
}

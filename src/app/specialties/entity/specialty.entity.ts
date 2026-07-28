// Plain domain object (CLAUDE.md §5.1) — no decorators, no DB knowledge. Mirrors one
// `specialties` row after the repository has narrowed the bigint id to a number. Carries both the
// internal numeric `id` and the external `publicId` (UUID); the response DTO exposes only
// `publicId` (as `id`) — the numeric id never leaves the service (spec §1, decision #8).
export class Specialty {
  id!: number;
  publicId!: string;
  name!: string;
  slug!: string;
  description!: string | null;
  createdAt!: Date;
  updatedAt!: Date;

  constructor(partial: Partial<Specialty>) {
    Object.assign(this, partial);
  }
}

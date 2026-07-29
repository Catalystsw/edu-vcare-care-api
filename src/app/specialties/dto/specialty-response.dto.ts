import type {Specialty} from '../entity/specialty.entity';

// Response DTO (CLAUDE.md §5.3) — controllers return this, never the entity. `id` is the
// EXTERNAL public_id (UUID); the numeric internal id is never exposed (spec §1, decision #8).
// Mirrors the contract schema `Specialty`. `createdAt` is serialized as an ISO-8601 string.
export class SpecialtyResponseDto {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  createdAt: string;

  private constructor(entity: Specialty) {
    this.id = entity.publicId;
    this.name = entity.name;
    this.slug = entity.slug;
    this.description = entity.description;
    this.createdAt = entity.createdAt.toISOString();
  }

  static from(entity: Specialty): SpecialtyResponseDto {
    return new SpecialtyResponseDto(entity);
  }
}

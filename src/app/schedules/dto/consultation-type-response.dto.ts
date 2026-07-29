import type {ConsultationType} from '../entity/consultation-type.entity';

// Response DTO (CLAUDE.md §5.3). `id` is the public UUID; `price` is minor units and the currency
// comes from the profile (not repeated per type — matches the contract's ConsultationType).
export class ConsultationTypeDto {
  id: string; // public_id
  name: string;
  durationMinutes: number;
  price: number; // minor units

  private constructor(entity: ConsultationType) {
    this.id = entity.publicId;
    this.name = entity.name;
    this.durationMinutes = entity.durationMinutes;
    this.price = entity.price;
  }

  static from(entity: ConsultationType): ConsultationTypeDto {
    return new ConsultationTypeDto(entity);
  }
}

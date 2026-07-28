// Plain domain object (CLAUDE.md §5.1) — mirrors one `consultation_types` row. `price` is minor
// units (currency comes from the profile, not stored here). `durationMinutes` is the slot slice
// size for later availability.
export class ConsultationType {
  id!: number;
  publicId!: string;
  doctorId!: number;
  name!: string;
  durationMinutes!: number;
  price!: number; // minor units
  createdAt!: Date;
  updatedAt!: Date;
  deletedAt!: Date | null;

  constructor(partial: Partial<ConsultationType>) {
    Object.assign(this, partial);
  }
}

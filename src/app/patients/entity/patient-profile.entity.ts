// Plain domain object (CLAUDE.md §5.1) — no decorators, no DB knowledge. Mirrors one
// `patient_profiles` row after the repository has narrowed bigints to numbers. `dateOfBirth`
// stays a `YYYY-MM-DD` string (pg returns DATE as a string); timestamps stay Date.
export class PatientProfile {
  id!: number;
  publicId!: string;
  userId!: number;
  dateOfBirth!: string | null;
  gender!: string | null;
  bloodType!: string | null;
  allergies!: string | null;
  chronicConditions!: string | null;
  timezone!: string;
  createdAt!: Date;
  updatedAt!: Date;
  deletedAt!: Date | null;

  constructor(partial: Partial<PatientProfile>) {
    Object.assign(this, partial);
  }
}

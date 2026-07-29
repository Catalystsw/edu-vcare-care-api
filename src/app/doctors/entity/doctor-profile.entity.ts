// Plain domain object (CLAUDE.md §5.1) — no decorators, no DB knowledge. Mirrors one
// `doctor_profiles` row after the repository has narrowed bigints to numbers.
export class DoctorProfile {
  id!: number;
  publicId!: string;
  userId!: number;
  headline!: string;
  bio!: string | null;
  yearsExperience!: number;
  languages!: string[];
  consultationFee!: number; // minor units
  currency!: string;
  defaultSlotMinutes!: number;
  timezone!: string;
  verificationStatus!: string;
  isAcceptingPatients!: boolean;
  createdAt!: Date;
  updatedAt!: Date;
  deletedAt!: Date | null;

  constructor(partial: Partial<DoctorProfile>) {
    Object.assign(this, partial);
  }
}

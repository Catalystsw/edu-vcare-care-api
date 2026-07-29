// Plain domain object (CLAUDE.md §5.1). Mirrors one `verification_documents` row. `fileUrl` is
// the object-storage KEY (never a raw/public URL); it is served only as a signed expiring URL
// computed per request, and is never logged (ADR 0006, spec §6).
export class VerificationDocument {
  id!: number;
  publicId!: string;
  doctorId!: number;
  type!: string;
  fileUrl!: string; // object-storage key
  status!: string;
  reviewedBy!: number | null;
  reviewNote!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
  deletedAt!: Date | null;

  constructor(partial: Partial<VerificationDocument>) {
    Object.assign(this, partial);
  }
}

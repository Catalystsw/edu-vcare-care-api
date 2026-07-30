// DTO-local type aliases (CLAUDE.md §6 — no inline interfaces in DTO/response files).

// The nested catalog object on ComplaintParseDto. `id` is the specialty's public_id (UUID); it can
// only be populated from a row the specialties service returned, which is what makes a fabricated
// slug structurally unrepresentable in the response (ai spec §3.3).
export interface SuggestedSpecialtyDto {
  id: string;
  name: string;
  slug: string;
}

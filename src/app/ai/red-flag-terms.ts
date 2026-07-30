// ═══════════════════════════════════════════════════════════════════════════════════════════════
// AWAITING CLINICAL REVIEW — this list is NOT clinically validated.
// (docs/ai/spec.md §12.3 + §20, the one genuinely-open item in the spec.)
//
// It is a best-effort ENGINEERING list, not a clinical instrument. A clinician must review it for
// both directions of error:
//   (a) MISSED emergencies — phrasings a patient would plausibly use that are absent here;
//   (b) FALSE FIRES — phrasings that match but are not emergencies (negation is the main source;
//       matching is phrase-level rather than token-level precisely to reduce that, which REDUCES
//       but does not ELIMINATE the residual — see red-flag-backstop.ts).
//
// ENGLISH ONLY in v1. The ARABIC term set is OWED, not delivered: an Arabic-language complaint
// receives NO backstop protection today and relies on the model's judgement alone. For a platform
// serving Arabic speakers that is a real coverage gap, left deliberately VISIBLE rather than
// silently patched.
//
// Do not present this list as clinically validated anywhere — not in docs, not in a UI, not in a
// commit message.
// ═══════════════════════════════════════════════════════════════════════════════════════════════

// Bumped on every content revision so a later clinical review is attributable per `ai_inferences`
// row (the row records `prompt_version`; a terms change ships with a prompt-version bump).
export const RED_FLAG_TERMS_VERSION = 'rf-1';

// PHRASE-level entries only — every one is multi-word. Bare tokens are explicitly FORBIDDEN: a
// bare `chest pain` token fires on "no chest pain", and reducing negation false-fires is the whole
// reason this is phrase-level.
//
// WRITING RULES for this list:
//   • lower-case (the matcher lower-cases the input);
//   • NO apostrophes — the matcher REMOVES them from both sides, so write `cant breathe`, which then
//     matches "cant", "can't" and "can’t" alike. `cannot` is a separate spelling and needs its own
//     entry where a patient would plausibly use it;
//   • no punctuation and single spaces only (input whitespace is already collapsed).
export const RED_FLAG_TERMS: readonly string[] = [
  // ── Cardiac (chest pain with radiation / autonomic features) ──
  'chest pain and left arm',
  'chest pain radiating',
  'chest pain spreading',
  'chest pain with sweating',
  'chest tightness and sweating',
  'crushing chest pain',
  'chest pain and cannot breathe',
  'chest pain and cant breathe',
  'chest pain and short of breath',
  'pressure in my chest and left arm',

  // ── Neurological (thunderclap headache, FAST stroke signs, seizure, consciousness) ──
  'worst headache of my life',
  'sudden worst headache',
  'thunderclap headache',
  'face is drooping',
  'face drooping',
  'one side of my face is drooping',
  'cannot lift my arm and slurred',
  'cant lift my arm and slurred',
  'slurred speech and weakness',
  'sudden slurred speech',
  'cannot speak properly suddenly',
  'cant speak properly suddenly',
  'sudden weakness on one side',
  'numbness on one side of my body',
  'having a seizure',
  'is having a seizure',
  'will not wake up',
  'wont wake up',
  'not waking up',
  'lost consciousness',
  'passed out and not responding',
  'unresponsive and not breathing',

  // ── Airway / breathing ──
  'cannot breathe',
  'can not breathe',
  'cant breathe',
  'struggling to breathe',
  'gasping for air',
  'turning blue',
  'lips are blue',
  'choking and cannot breathe',
  'choking and cant breathe',

  // ── Anaphylaxis ──
  'throat is closing',
  'throat is swelling',
  'tongue is swelling',
  'hives and cannot breathe',
  'hives and cant breathe',
  'hives and trouble breathing',

  // ── Bleeding / trauma ──
  'bleeding and will not stop',
  'bleeding and wont stop',
  'bleeding that will not stop',
  'bleeding that wont stop',
  'uncontrolled bleeding',
  'coughing up blood',
  'vomiting blood',
  'bone is sticking out',
  'hit by a car',

  // ── Self-harm / suicidal ideation ──
  'want to kill myself',
  'going to kill myself',
  'want to end my life',
  'planning to end my life',
  'thinking about killing myself',
  'want to die and have a plan',

  // ── Infection with neurological features ──
  'fever and stiff neck',
  'high fever and confusion',
  'fever and cannot stay awake',
  'fever and cant stay awake',

  // ── Obstetric ──
  'pregnant and bleeding',
  'pregnant with severe abdominal pain',
  'pregnant and severe pain',

  // ── Neonate / infant fever ──
  'newborn with a fever',
  'baby has a fever and is limp',
  'infant with a high fever',

  // ── Poisoning / overdose ──
  'took an overdose',
  'overdosed on',
  'swallowed poison',
  'drank bleach',

  // ── Vision ──
  'suddenly cannot see',
  'suddenly cant see',
  'sudden loss of vision',
  'lost vision in one eye',
];

# Educational use notice

**This repository is course material. It is not a product.**

It is part of the **vcare** teaching project — a fictional "Virtual Care Platform" built by
Catalyst AI & Tech for its *AI for Backend* course — and exists solely for
**education and demonstration**. The three repositories of the project are:

- [`edu-vcare-identity-api`](https://github.com/Catalystsw/edu-vcare-identity-api) — Identity & Access service
- [`edu-vcare-care-api`](https://github.com/Catalystsw/edu-vcare-care-api) — Care service (marketplace, booking, AI features)
- [`edu-vcare-hub`](https://github.com/Catalystsw/edu-vcare-hub) — cross-service documentation hub

## What that means in practice

- **Not for production.** Nothing here has been deployed to, or hardened for, a real
  environment. Do not run it against real users or real data.
- **Not fully audited.** The code and documents were written — in large part with AI coding
  assistants, live, as the course material itself — to demonstrate a workflow. They were
  reviewed for teaching purposes, not independently audited. There has been no security
  audit, penetration test, or compliance review (HIPAA, GDPR, or any other regime), and the
  documents may describe designs more confidently than the code has earned.
- **Not medical software.** The platform, its doctors, patients and records are fictional.
  The AI features (complaint parsing, ICD-10 code suggestion, the booking agent) are
  demonstrations of engineering patterns. They are not medical advice, not a medical device,
  and must never inform a clinical decision.
- **Deliberately incomplete.** Some features are left unfinished on purpose as exercises for
  students, and some known gaps are documented rather than fixed.
- **Test fixtures are not secrets.** Any keys, tokens, passwords or connection strings in
  example and test files (`.env.example`, `.env.test*`, test helpers) are throwaway values
  for local tests. Never reuse them anywhere.
- **No support.** The repositories may change, break, or stop being maintained without
  notice. Issues and pull requests may go unanswered.

## License — noncommercial only

The contents of this repository are licensed under the
[PolyForm Noncommercial License 1.0.0](./LICENSE.md). In short: you may read, run, modify and
share it for **noncommercial purposes** — personal study, teaching, research — as long as you
keep the license and the copyright notice. **Commercial use is not permitted** without prior
written permission from Catalyst AI & Tech. The license text, not this summary, is what
governs.

The software is provided **as is, without warranty of any kind**, and the authors accept no
liability for any use of it. Third-party dependencies remain under their own licenses.

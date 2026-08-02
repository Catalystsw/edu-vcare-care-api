#!/usr/bin/env bash
#
# One-shot demo of the Phase-2d BOOKING AGENT (docs/booking-agent/spec.md).
#
#   OPENAI_KEY=sk-... ./scripts/demo-booking-agent.sh
#
# It brings up a throwaway Postgres + Redis, migrates, seeds ONE verified doctor (with a specialty,
# a week of working hours and two consultation types) plus a patient profile, mints a patient JWT
# against a throwaway keypair, boots the API, and then drives the full flow:
#
# Per-turn spend is NOT persisted: it lives in the structured log line and the Redis budget
# counters. The durable record of the flow is `audit_logs` (agent.booking_proposed/confirmed).
#
#   turn 1  "I need a cardiologist next week"      -> search_doctors
#   turn 2  "Book me the earliest slot"            -> find_available_slots + propose_booking
#   confirm POST /ai/booking-agent/bookings        -> a REAL consultation, no LLM in the path
#
# COST: the two turns hit the real provider. Everything else is free.
#
# Idempotent-ish: it recreates its own containers each run. It touches nothing you already have.
set -uo pipefail

PG_NAME=agent-demo-pg
REDIS_NAME=agent-demo-redis
PG_PORT=55532
REDIS_PORT=56479
API_PORT=3311
BASE="http://127.0.0.1:${API_PORT}/api"
WORKDIR="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
LOG="${LOG:-/tmp/booking-agent-demo.log}"
trap 'cp "$TMP/server.log" "$LOG" 2>/dev/null; rm -rf "$TMP"; [ -n "${API_PID:-}" ] && kill "$API_PID" 2>/dev/null' EXIT

step() { printf '\n\033[1;36m── %s\033[0m\n' "$*"; }
note() { printf '   %s\n' "$*"; }

[ -n "${OPENAI_KEY:-}" ] || { echo "OPENAI_KEY is required"; exit 2; }

# ── 1. Datastores ────────────────────────────────────────────────────────────────────────────
step "Starting throwaway Postgres + Redis"
docker rm -f "$PG_NAME" "$REDIS_NAME" >/dev/null 2>&1
docker run -d --name "$PG_NAME" -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=care \
  -p "${PG_PORT}:5432" pgvector/pgvector:pg16 >/dev/null
docker run -d --name "$REDIS_NAME" -p "${REDIS_PORT}:6379" redis:7 >/dev/null
until docker exec "$PG_NAME" pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
note "postgres :$PG_PORT · redis :$REDIS_PORT"

# ── 2. Throwaway RS256 keypair ───────────────────────────────────────────────────────────────
# The service VERIFIES user JWTs with Identity's public key; for a local demo we mint our own pair
# and hand the public half to the server. No real credential is involved.
step "Minting a throwaway RS256 keypair"
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$TMP/priv.pem" 2>/dev/null
openssl rsa -pubout -in "$TMP/priv.pem" -out "$TMP/pub.pem" 2>/dev/null
PUB_ESCAPED="$(awk '{printf "%s\\n", $0}' "$TMP/pub.pem")"

export NODE_ENV=development
export PORT="$API_PORT"
export DATABASE_URL="postgres://postgres:postgres@localhost:${PG_PORT}/care"
export REDIS_URL="redis://localhost:${REDIS_PORT}"
export JWT_ACCESS_PUBLIC_KEY="$PUB_ESCAPED"
export SERVICE_JWT_PUBLIC_KEY="$PUB_ESCAPED"
export IDENTITY_BASE_URL="http://localhost:9/unused"   # unreachable on purpose: Case-2 hydration
export SERVICE_CLIENT_ID=demo                          # must DEGRADE, never fail (CLAUDE.md §14)
export SERVICE_CLIENT_SECRET=demo
export S3_BUCKET=demo
export S3_REGION=us-east-1
export BOOKING_AGENT_ENABLED=true
export OPENAI_KEY

# ── 3. Schema ────────────────────────────────────────────────────────────────────────────────
step "Running migrations"
cd "$WORKDIR"
npm run --silent migrate || exit 1

# ── 4. Seed ──────────────────────────────────────────────────────────────────────────────────
# One verified, accepting doctor in Africa/Cairo with a full working week and two offerings, plus a
# patient profile (booking snapshots the patient timezone, so the profile must exist).
step "Seeding one doctor + one patient"
docker exec -i "$PG_NAME" psql -U postgres -d care -q <<'SQL'
INSERT INTO specialties (slug, name, description)
VALUES ('cardiology', 'Cardiology', 'Heart and vascular care')
ON CONFLICT DO NOTHING;

INSERT INTO doctor_profiles
  (user_id, headline, bio, years_experience, languages, consultation_fee, currency,
   default_slot_minutes, timezone, verification_status, is_accepting_patients)
VALUES
  (1001, 'Consultant Cardiologist',
   'Interventional cardiology, heart failure and preventive care.',
   12, ARRAY['en','ar'], 45000, 'EGP', 30, 'Africa/Cairo', 'verified', true)
ON CONFLICT DO NOTHING;

INSERT INTO doctor_specialties (doctor_id, specialty_id, is_primary)
SELECT d.id, s.id, true FROM doctor_profiles d, specialties s
WHERE d.user_id = 1001 AND s.slug = 'cardiology'
ON CONFLICT DO NOTHING;

-- A full Sun–Thu working week, 09:00–17:00 local. Weekday 0 = Sunday.
INSERT INTO working_hours (doctor_id, weekday, start_time, end_time)
SELECT d.id, w, TIME '09:00', TIME '17:00'
FROM doctor_profiles d, generate_series(0, 6) AS w
WHERE d.user_id = 1001;

INSERT INTO consultation_types (doctor_id, name, duration_minutes, price)
SELECT d.id, 'Initial consultation', 30, 45000 FROM doctor_profiles d WHERE d.user_id = 1001;
INSERT INTO consultation_types (doctor_id, name, duration_minutes, price)
SELECT d.id, 'Follow-up', 15, 25000 FROM doctor_profiles d WHERE d.user_id = 1001;

INSERT INTO patient_profiles (user_id, timezone) VALUES (2001, 'Africa/Cairo')
ON CONFLICT DO NOTHING;
SQL

# ── 5. Token ─────────────────────────────────────────────────────────────────────────────────
PATIENT_JWT="$(TEST_JWT_PRIVATE_KEY="$(cat "$TMP/priv.pem")" npx --yes tsx -e "
  import jwt from 'jsonwebtoken';
  process.stdout.write(jwt.sign(
    {user_id: 2001, role: 'patient', status: 'active'},
    process.env.TEST_JWT_PRIVATE_KEY!,
    {algorithm: 'RS256', subject: '2001', expiresIn: '2h'},
  ));
")"

# ── 6. API ───────────────────────────────────────────────────────────────────────────────────
step "Booting the API on :$API_PORT"
npx tsx src/server.ts >"$TMP/server.log" 2>&1 &
API_PID=$!
for _ in $(seq 1 40); do
  curl -sf "$BASE/health" >/dev/null 2>&1 && break
  sleep 0.5
done
curl -sf "$BASE/health" >/dev/null || { echo "server did not come up:"; tail -30 "$TMP/server.log"; exit 1; }

# Auth is a COOKIE, not a bearer header (src/lib/auth/authenticate.ts).
say() {
  curl -s -X POST "$BASE/ai/booking-agent/messages" \
    -H 'Content-Type: application/json' \
    -H "Cookie: access_token=$PATIENT_JWT" \
    -d "$1"
}

# ── 7. The flow ──────────────────────────────────────────────────────────────────────────────
step 'TURN 1 — "I need a cardiologist next week"'
R1="$(say '{"message":"I need to see a cardiologist sometime next week, ideally in the morning."}')"
echo "$R1" | python3 -m json.tool
SESSION="$(echo "$R1" | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"]["sessionId"])')"

step 'TURN 2 — "Book me the earliest slot"'
R2="$(say "{\"sessionId\":\"$SESSION\",\"message\":\"The initial consultation works. Please take the earliest morning slot you found and make me an offer.\"}")"
echo "$R2" | python3 -m json.tool
PROPOSAL="$(echo "$R2" | python3 -c '
import json,sys
p = json.load(sys.stdin)["data"]["proposal"]
print(p["proposalId"] if p else "")
')"

if [ -z "$PROPOSAL" ]; then
  note "No proposal yet — the model asked a clarifying question. Continue the conversation with:"
  note "  curl -s -X POST $BASE/ai/booking-agent/messages -H 'Content-Type: application/json' \\"
  note "    -H \"Cookie: access_token=\$PATIENT_JWT\" -d '{\"sessionId\":\"$SESSION\",\"message\":\"...\"}'"
  exit 0
fi

step "CONFIRM — POST /ai/booking-agent/bookings (no LLM in this path)"
curl -s -X POST "$BASE/ai/booking-agent/bookings" \
  -H 'Content-Type: application/json' \
  -H "Cookie: access_token=$PATIENT_JWT" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d "{\"sessionId\":\"$SESSION\",\"proposalId\":\"$PROPOSAL\"}" | python3 -m json.tool

step "AUDIT TRAIL"
docker exec "$PG_NAME" psql -U postgres -d care -At \
  -c "SELECT action, entity_id, metadata->>'proposalId' FROM audit_logs WHERE action LIKE 'agent.%' ORDER BY id;"

step "Reproduce by hand"
cat <<EOF
export JWT='$PATIENT_JWT'
export SESSION='$SESSION'

# 1. talk to the agent (omit sessionId to start a new conversation)
curl -s -X POST $BASE/ai/booking-agent/messages \\
  -H 'Content-Type: application/json' -H "Cookie: access_token=\$JWT" \\
  -d '{"sessionId":"'"\$SESSION"'","message":"I need a cardiologist next week"}' | python3 -m json.tool

# 2. confirm the offer it made (proposalId comes from the response above)
curl -s -X POST $BASE/ai/booking-agent/bookings \\
  -H 'Content-Type: application/json' -H "Cookie: access_token=\$JWT" \\
  -H "Idempotency-Key: \$(uuidgen)" \\
  -d '{"sessionId":"'"\$SESSION"'","proposalId":"<PROPOSAL_ID>"}' | python3 -m json.tool
EOF

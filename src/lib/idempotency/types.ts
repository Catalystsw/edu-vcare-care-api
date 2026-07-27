export interface IdempotencyOptions {
  // When true, the Idempotency-Key header is mandatory (400 if missing).
  strict?: boolean;
}

// Integration-test config. Runs real HTTP (supertest) against real DB + Redis.
// Requires a running Postgres + Redis (see docker-compose.yml).
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests/integration'],
  // Naming convention: integration tests end with .integration.test.ts
  testMatch: ['**/*.integration.test.ts'],
  setupFiles: ['<rootDir>/tests/setup.ts'],
  // Migrate the test DB once before the suite; close the pool after.
  globalSetup: '<rootDir>/tests/integration/global-setup.ts',
  globalTeardown: '<rootDir>/tests/integration/global-teardown.ts',
  // Serial so suites don't fight over DB state.
  maxWorkers: 1,
  forceExit: true,
};

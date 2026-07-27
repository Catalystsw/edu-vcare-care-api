// Unit-test config. Fast, isolated, no live infra required.
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  // Unit tests only — never scan src/ or the integration suite.
  roots: ['<rootDir>/tests/unit'],
  testMatch: ['**/*.test.ts'],
  // Load .env.test + reflect-metadata before any source module is imported.
  setupFiles: ['<rootDir>/tests/setup.ts'],
};

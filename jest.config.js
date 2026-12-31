/** @type {import("jest").Config} */
module.exports = {
  testEnvironment: "node",
  roots: ["<rootDir>/app/server", "<rootDir>/packages"],
  testMatch: ["**/*.test.ts"],
  transform: { "^.+\\.ts$": ["ts-jest", { tsconfig: "<rootDir>/tsconfig.jest.json" }] },
  moduleNameMapper: { "^@shortly/database$": "<rootDir>/packages/database/src/index.ts" },
  modulePathIgnorePatterns: ["/dist/"],
  globalSetup: "<rootDir>/packages/database/test/global-setup.ts",
  globalTeardown: "<rootDir>/packages/database/test/global-teardown.ts",
  // Suites share one database and reset it, so they must not overlap.
  maxWorkers: 1,
};

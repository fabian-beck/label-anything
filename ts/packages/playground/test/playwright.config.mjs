// Playwright configuration of the playground's browser tests (Chromium only), run on the
// built dist/ (npm run test:browser -w @label-anything/playground).
// CHROMIUM_PATH selects a browser executable when the installed Playwright browsers do
// not match the version of @playwright/test.
// The explainer's tests, and those of the home page's header and examples, run after the playground's:
// the playground compares the two engines, which agree only while no wall-clock guard
// fires (ADR solver/time-budget), and solves running beside them would take the CPU they need.
import { defineConfig } from "@playwright/test";

const executablePath = process.env.CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.pw\.mjs$/,
  reporter: "list",
  timeout: 90_000,
  workers: 2,
  outputDir: "../test-results",
  projects: [
    { name: "playground", testMatch: /playground\.pw\.mjs$/ },
    { name: "explainer", testMatch: /explain\.pw\.mjs$/, dependencies: ["playground"] },
    { name: "hero", testMatch: /hero\.pw\.mjs$/, dependencies: ["playground"] },
    { name: "showcase", testMatch: /showcase\.pw\.mjs$/, dependencies: ["playground"] },
    { name: "worker", testMatch: /worker\.pw\.mjs$/, dependencies: ["playground"] },
    { name: "charts", testMatch: /charts\.pw\.mjs$/, dependencies: ["playground"] },
    { name: "graphs", testMatch: /graphs\.pw\.mjs$/, dependencies: ["playground"] },
  ],
  use: {
    browserName: "chromium",
    headless: true,
    viewport: { width: 1280, height: 800 },
    launchOptions: executablePath ? { executablePath } : {},
  },
});

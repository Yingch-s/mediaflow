import { join } from 'node:path'
import { defineConfig } from '@playwright/test'
import { baseURL, dataRoot } from './tests/settings'

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  timeout: 45_000,
  outputDir: join(dataRoot, 'studio-test-results'),
  use: {
    baseURL,
    browserName: 'chromium',
    channel: 'chromium',
    viewport: { width: 1366, height: 900 },
  },
})

import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  workers: 1,
  use: { channel: 'chrome', baseURL: `http://localhost:${process.env.KIOT_PORT ?? 18080}` },
});

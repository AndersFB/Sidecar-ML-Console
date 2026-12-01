/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import { configDefaults } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const webStorageOff = process.allowedNodeEnvironmentFlags.has('--no-experimental-webstorage')
  ? ['--no-experimental-webstorage']
  : [];

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: true,
    port: 5173,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    // e2e/ holds Playwright specs, which match Vitest's default `**/*.spec.ts`
    // glob. Without this they would be collected into jsdom and fail on import.
    exclude: [...configDefaults.exclude, 'e2e/**'],
    // Node 25+ ships its own `localStorage` global, which shadows jsdom's and
    // is undefined without --localstorage-file: every test touching storage
    // failed with "Cannot read properties of undefined (reading 'clear')".
    // Node only knows the flag from 22.4 and refuses to start with an
    // unknown one, so pass it only where it exists.
    poolOptions: {
      forks: { execArgv: webStorageOff },
      threads: { execArgv: webStorageOff },
    },
  },
});

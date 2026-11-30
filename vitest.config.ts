import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Frontend-тесты изолированы от Tauri: DOM создаёт jsdom, а IPC заменяется моками.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    clearMocks: true,
    restoreMocks: true,
  },
});

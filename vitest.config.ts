import { configDefaults, defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Frontend-тесты изолированы от Tauri: DOM создаёт jsdom, а IPC заменяется моками.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    clearMocks: true,
    restoreMocks: true,
    // Рабочие файлы этапов (копии тестов, замеры, черновики) живут в `.sandbox` и
    // приезжают на зеркало вместе с деревом. Без исключения vitest считает их
    // отдельными тест-файлами и падает на сборе (#231).
    exclude: [...configDefaults.exclude, '.sandbox/**'],
  },
});

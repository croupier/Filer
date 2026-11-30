import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// jsdom не моделирует прокрутку и наблюдение за размером, но UI закономерно
// вызывает эти DOM API. Полифиллы нужны только тестовому окружению.
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn();
if (!Element.prototype.scrollTo) Element.prototype.scrollTo = vi.fn();
if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// Каждый тест получает чистый DOM, иначе aria-названия начинают дублироваться.
afterEach(() => {
  cleanup();
});

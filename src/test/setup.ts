import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// jsdom не моделирует прокрутку, но BottomDock закономерно вызывает этот DOM API.
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn();

// Каждый тест получает чистый DOM, иначе aria-названия начинают дублироваться.
afterEach(() => {
  cleanup();
});

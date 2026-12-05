import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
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

// Ожидание элемента по умолчанию — секунда. Под параллельными прогонами на
// зеркале (рядом идут cargo и живой контур) очередь микрозадач после rightClick
// в неё не укладывается, и проверки падают на findByRole в группе «контекстное
// меню панели» (#231). Запас в 2 с — тот же, что точечно стоял в группе TC 2.7.
configure({ asyncUtilTimeout: 2000 });

// Каждый тест получает чистый DOM, иначе aria-названия начинают дублироваться.
afterEach(() => {
  cleanup();
});

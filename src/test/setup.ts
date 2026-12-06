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
//
// 2 с — не компромисс ради #242, и подъём бюджета задачу не лечит: на 5 с полные
// прогоны дали 4 красных из 12, а сообщение о падении сменилось с «Unable to find
// an element» на «Test timed out in 5000ms» — диагностика стала хуже при том же
// результате. Причина измерена 06.12.2026 и лежит вне продукта: тот же
// FilePanel.test.tsx даёт 20 зелёных из 20 последовательных прогонов (максимум
// проверки 741 мс) и 3 красных из 5, если рядом в том же зеркале идёт полный
// набор; падают ровно те же ожидания на 2 с — 2026–2037 мс. Два vitest
// переписывают общий деп-кэш и делят CPU, поэтому правило — один vitest на
// зеркало, прогоны не совмещать с `scripts/check.sh` или драйвером мутаций.
configure({ asyncUtilTimeout: 2000 });

// Каждый тест получает чистый DOM, иначе aria-названия начинают дублироваться.
afterEach(() => {
  cleanup();
});

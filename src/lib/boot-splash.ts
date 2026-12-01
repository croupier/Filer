const SPLASH_ID = 'boot-splash';
const HIDDEN_CLASS = 'is-hidden';
// Снимаем узел чуть позже CSS-перехода в index.html, чтобы он не исчез до конца
// затухания. При `prefers-reduced-motion` перехода нет, и задержка незаметна.
const FADE_MS = 260;

/**
 * Убирает приветственный экран, описанный прямо в `index.html`.
 *
 * Экран нужен потому, что между созданием нативного окна и первой отрисовкой
 * React документ пуст: без него старт выглядит белой вспышкой перед интерфейсом.
 * Узел принадлежит HTML, а не дереву React, поэтому React его не перерисовывает
 * и не удаляет — это делает эта функция. Повторный вызов безопасен.
 */
export function hideBootSplash(doc: Document = document): void {
  const splash = doc.getElementById(SPLASH_ID);
  if (!splash) return;
  splash.classList.add(HIDDEN_CLASS);
  window.setTimeout(() => splash.parentElement?.removeChild(splash), FADE_MS);
}

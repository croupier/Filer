import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_VERSION } from './version';

// Релиз считается зафиксированным, только если номер совпадает во всех трёх
// манифестах: `package.json` читает интерфейс, `tauri.conf.json` определяет
// версию бандла, а `Cargo.toml` попадает в метаданные Rust-библиотеки. Теги
// `v<версия>` ставятся по этому же номеру, поэтому расхождение здесь ломает
// сопоставление «установленная сборка — коммит».
//
// Путь берётся из рабочей директории запуска, а не из `import.meta.url`: под
// vitest модуль отдаёт http-URL, и чтение по нему падает до всякой проверки.
const read = (relative: string) => readFileSync(resolve(process.cwd(), relative), 'utf8');

describe('версия приложения', () => {
  it('совпадает во всех манифестах сборки', () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect((JSON.parse(read('package.json')).version as string)).toBe(APP_VERSION);
    expect((JSON.parse(read('src-tauri/tauri.conf.json')).version as string)).toBe(APP_VERSION);
    expect(read('src-tauri/Cargo.toml')).toContain(`version = "${APP_VERSION}"`);
  });
});

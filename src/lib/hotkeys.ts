import type { ShellPlatform } from './files';

// Функциональные клавиши Filer не должны перехватывать системные сочетания:
// Alt+F4 — закрытие окна, Ctrl+F5/F6 — команды ОС/терминала, Meta — системный launcher.
// Shift оставляем: он меняет смысл F7 и Delete внутри самого Filer.
export function isUnmodifiedFileHotkey(event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>) {
  return !event.ctrlKey && !event.metaKey && !event.altKey;
}

/// Донор называет клавишу выхода только для Windows: «ALT+F4 Exit»
/// (`.sandbox/tc-help/menu_fileoperations.htm`), пары для macOS и Linux в справке нет.
/// Поэтому клавиша печатается там, где её держит оболочка этой платформы, и не печатается
/// там, где её нет: обещание несуществующего сочетания было бы хуже молчания.
export function quitShortcutKey(platform: ShellPlatform): string | undefined {
  return platform === 'windows' ? 'Alt+F4' : undefined;
}

/// Строка справки про выход: метка — сама клавиша на Windows и пункт меню на остальных
/// платформах, текст называет владельца закрытия и общий страж обоих входов.
export function quitHelpRow(platform: ShellPlatform): { label: string; value: string } {
  if (platform === 'windows') {
    return {
      label: 'Alt+F4',
      value:
        'Закрыть окно (Файл → «Закрыть»): клавишу держит оболочка окна, приложение её не перехватывает; крестик, клавиша и пункт меню проходят через один страж выхода',
    };
  }
  const owner =
    platform === 'macos' ? 'оболочка macOS' : platform === 'linux' ? 'оконный менеджер' : 'оболочка окна';
  return {
    label: 'Файл → «Закрыть»',
    value:
      `Выход из приложения: закрытие окна держит ${owner}, донорская клавиша Alt+F4 относится к Windows и на этой платформе не обещается. Крестик, клавиша оболочки и пункт «Файл → Закрыть» проходят через один страж: при живой задаче выходит подтверждение с числами`,
  };
}

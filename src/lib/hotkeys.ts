// Функциональные клавиши Filer не должны перехватывать системные сочетания:
// Alt+F4 — закрытие окна, Ctrl+F5/F6 — команды ОС/терминала, Meta — системный launcher.
// Shift оставляем: он меняет смысл F7 и Delete внутри самого Filer.
export function isUnmodifiedFileHotkey(event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>) {
  return !event.ctrlKey && !event.metaKey && !event.altKey;
}

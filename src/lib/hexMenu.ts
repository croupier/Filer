import type { HexSel } from './hexdump';

/// Донорский правый клик в hex-теле Lister: «the right-click context menu can be used to copy
/// the selection as text or hexadecimal characters, or to search for the highlighted text using
/// Google» (`.sandbox/tc-help/listercontents.htm`). До этого этапа оба глагола жили только
/// кнопками в шапке окна, и отказ становился виден лишь после нажатия.
///
/// Пункт «искать выделенное в Google» в меню сознательно не добавлен: он уводит показанные
/// байты чужого файла в сторонний сервис. Молчаливого такого глагола в окне не будет —
/// сначала отдельная задача с явным согласием пользователя.

/// Глаголы меню. Порядок — донорский: сначала текст, потом шестнадцатеричные символы,
/// затем служебное снятие выделения (его у донора в этом меню нет, но без него выделение
/// пришлось бы снимать клавишей).
export type HexMenuVerb = 'copy-text' | 'copy-hex' | 'clear';

/// Что окно знает о выделении в момент правого клика. Снимок, а не живое чтение: `focus()`
/// первого пункта меню и клик по нему сбрасывают нативное выделение вебвью, и копирование
/// по пункту иначе отвечало бы «ничего не выделено» на только что показанное выделение.
export type HexMenuState = {
  /// Клавиатурное выделение окна (`Ctrl+A`, `Shift+стрелки`): `null` — его нет.
  step: HexSel | null;
  /// Мышиное выделение вебвью: `text` — его строковое содержимое, `row` — номер строки
  /// hex-тела под началом выделения или `null`, если начало лежит вне тела (шапка, плашка).
  native: { text: string; row: number | null };
};

export type HexMenuItem = {
  verb: HexMenuVerb;
  label: string;
  enabled: boolean;
  /// Чем меню объясняет неактивность (или какой клавишей глагол дублируется).
  hint: string;
};

/// Есть ли что копировать: своё выделение окна или мышиное внутри строки hex-тела.
export function hexHasSelection(state: HexMenuState): boolean {
  return state.step !== null || (state.native.row !== null && state.native.text.length > 0);
}

/// Причина отказа: пустое выделение и выделение вне hex-тела донор различает молча, здесь
/// они названы разными словами — второе значит, что пользователь выделил шапку окна.
/// Строки общие с копированием (`copyHexSelection` в окне): меню объясняет неактивность
/// теми же словами, которыми окно отвечает на `Ctrl+C`, иначе две подсказки разошлись бы.
export const HEX_REFUSAL_EMPTY = 'Ничего не выделено: в буфер обмена ничего не пошло';
export const HEX_REFUSAL_OUTSIDE =
  'Выделение взято не из hex-тела (смещение или текст за пределами строк): копировать нечего';

export function hexMenuRefusal(state: HexMenuState): string {
  if (state.native.text.length > 0 && state.native.row === null) return HEX_REFUSAL_OUTSIDE;
  return HEX_REFUSAL_EMPTY;
}

export function hexMenuItems(state: HexMenuState): HexMenuItem[] {
  const has = hexHasSelection(state);
  const refusal = hexMenuRefusal(state);
  return [
    {
      verb: 'copy-text',
      label: 'Копировать выделение как текст',
      enabled: has,
      hint: has ? 'Ctrl+C' : refusal,
    },
    {
      verb: 'copy-hex',
      label: 'Копировать выделение шестнадцатеричными символами',
      enabled: has,
      hint: has ? 'Ctrl+Shift+C' : refusal,
    },
    {
      verb: 'clear',
      label: 'Снять выделение',
      enabled: has,
      hint: has ? '' : refusal,
    },
  ];
}

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MenuBar } from './MenuBar';

/// Флажок пункта рисует `MenuSurface` галочкой lucide с классом `text-blue-400`;
/// вторая галочка пункта («Функция подключена») — изумрудная, её проверка не трогает.
function checkedMark(item: HTMLElement): boolean {
  return item.querySelector('svg.text-blue-400') !== null;
}

describe('MenuBar', () => {
  it('подключает «Показать в проводнике» к действию файла', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Файл' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Показать в проводнике/ }));

    expect(onAction).toHaveBeenCalledWith('file.reveal', ['Файл', 'Показать в проводнике']);
  });

  it('подключает SHA-256 к действию файла', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Файл' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Хеш SHA-256/ }));

    expect(onAction).toHaveBeenCalledWith('file.hash', ['Файл', 'Хеш SHA-256']);
  });

  it('подключает открытие стандартного терминала', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Открыть терминал/ }));

    expect(onAction).toHaveBeenCalledWith('panel.terminal', ['Команды', 'Открыть терминал']);
  });

  it('подключает отметку группы и её снятие (TC 1.5)', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    // Клавиши печатаются в меню, как у сравнения: пользователь сверяет привычку
    // по подсказке, а пункт обязан звать тот же обработчик, что и клавиша.
    expect(screen.getByText('Num+')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Отметить группу/ }));
    expect(onAction).toHaveBeenCalledWith('selection.mark-group', ['Команды', 'Отметить группу…']);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    expect(screen.getByText('Num-')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Снять отметку с группы/ }));
    expect(onAction).toHaveBeenCalledWith('selection.unmark-group', ['Команды', 'Снять отметку с группы…']);
  });

  it('снятие выделения называет клавишу цифровой группы (TC 1.5, #350)', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    // Подсказка у `Ctrl+Num-` есть только здесь: у сочетаний цифровой группы нет
    // ничего, кроме этого меню, поэтому снятая подпись делает клавишу невидимой.
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    expect(screen.getByText('Ctrl+A')).toBeTruthy();
    expect(screen.getByText('Ctrl+Num-')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Снять выделение/ }));
    expect(onAction).toHaveBeenCalledWith('selection.none', ['Команды', 'Снять выделение']);

    // Обе модификаторные клавиши семейства печатаются и у соседних пунктов: у них
    // нет другого входа, кроме этого меню и цифровой группы.
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    expect(screen.getByText('Num*')).toBeTruthy();
    expect(screen.getByText('Alt+Num+')).toBeTruthy();
  });

  it('подключает снимок отметки и её возврат (TC 1.5, #348)', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    expect(screen.getByText('Num/')).toBeTruthy();
    // Якорь обязан быть с конца строки: пункт #349 «Сохранить выделение в файл…»
    // начинается с тех же слов, и без `$` `getByRole` нашёл бы два элемента.
    fireEvent.click(screen.getByRole('menuitem', { name: /^Сохранить выделение$/ }));
    expect(onAction).toHaveBeenCalledWith('selection.save', ['Команды', 'Сохранить выделение']);

    // Клик по пункту закрывает список, поэтому второй вход обязан вернуть меню на
    // экран: без этого клавиша уходит несуществующему элементу, и проверка
    // утверждает закрытие вместо команды (Этап 193).
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Восстановить выделение/ }));
    expect(onAction).toHaveBeenCalledWith('selection.restore', ['Команды', 'Восстановить выделение']);
  });

  it('подключает запись и чтение набора выделения из файла (TC 1.5, #349)', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    // Многоточие называет открытие окна пути: пункт без него стал бы вторым входом
    // команды без окна, то есть копией #348.
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Сохранить выделение в файл/ }));
    expect(onAction).toHaveBeenCalledWith('selection.save-file', ['Команды', 'Сохранить выделение в файл…']);

    // Клик по пункту закрывает список, поэтому второй вход обязан вернуть меню.
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Загрузить выделение из файла/ }));
    expect(onAction).toHaveBeenCalledWith('selection.load-file', ['Команды', 'Загрузить выделение из файла…']);

    // Порядок и отсутствие клавиши читаются по тексту строк: `textContent` включает
    // подсказку сочетания, поэтому выдуманная метка сюда уже попадает.
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    const labels = screen.getAllByRole('menuitem').map((node) => node.textContent ?? '');
    const at = labels.findIndex((label) => label.startsWith('Сохранить выделение в файл'));
    expect(labels[at]).toBe('Сохранить выделение в файл…');
    expect(labels[at + 1]).toBe('Загрузить выделение из файла…');
  });

  it('подключает внутренний буфер файлов', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Буфер обмена/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Вставить/ }));

    expect(onAction).toHaveBeenCalledWith('clipboard.paste', ['Команды', 'Буфер обмена', 'Вставить']);
  });

  it('подключает сравнение каталогов и обещает его горячую клавишу', () => {
    const onAction = vi.fn();
    const first = render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    // `Shift+F2` напечатан в меню: у донора это сочетание относится к сравнению,
    // и пользователь сверяет привычку по подсказке, а не по исходнику. Проверка до
    // клика — сам выбор пункта закрывает всплывающее меню, и подсказки уже нет в DOM.
    expect(screen.getByText('Shift+F2')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /Сравнить каталоги/ }));
    expect(onAction).toHaveBeenCalledWith('panel.compare', ['Команды', 'Сравнить каталоги']);
    first.unmount();

    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Сравнить с подкаталогами/ }));
    expect(onAction).toHaveBeenCalledWith('panel.compareDeep', ['Команды', 'Сравнить с подкаталогами']);
  });

  it('пункты активного сравнения недоступны без сравнения', () => {
    const onAction = vi.fn();
    const inactive = render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    expect(screen.getByRole('menuitem', { name: /Скрыть одинаковые/ })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: /Снять сравнение/ })).toBeDisabled();
    inactive.unmount();

    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} compareActive />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Скрыть одинаковые/ }));
    expect(onAction).toHaveBeenCalledWith('panel.compareHideSame', ['Команды', 'Скрыть одинаковые']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Снять сравнение/ }));
    expect(onAction).toHaveBeenCalledWith('panel.compareClear', ['Команды', 'Снять сравнение']);
  });

  it('пункт ориентации показывает целевое состояние, а не текущее', () => {
    const first = render(<MenuBar onAction={vi.fn()} showHidden bookmarks={[]} orientation="side-by-side" />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    expect(screen.getByRole('menuitem', { name: /Панели одна над другой/ })).toBeTruthy();
    first.unmount();

    render(<MenuBar onAction={vi.fn()} showHidden bookmarks={[]} orientation="stacked" />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    expect(screen.getByRole('menuitem', { name: /^Панели рядом/ })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /Панели одна над другой/ })).toBeNull();
  });

  it('пункт ориентации шлёт смену в стопку', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Панели одна над другой/ }));
    expect(onAction).toHaveBeenCalledWith('view.stacked', ['Вид', 'Панели одна над другой']);
  });

  it('из стопки тот же пункт шлёт возврат к соседним панелям', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} orientation="stacked" />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Панели рядом/ }));
    expect(onAction).toHaveBeenCalledWith('view.sideBySide', ['Вид', 'Панели рядом']);
  });

  it('флажок стоит у текущего состояния, а не у цели переключения', () => {
    const first = render(<MenuBar onAction={vi.fn()} showHidden bookmarks={[]} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    // Соседние панели уже включены: пункт предлагает «одна над другой» и флажка
    // не имеет. Иначе галочка вводит в заблуждение — пользователь решит, что
    // стопка уже включена.
    expect(checkedMark(first.getByRole('menuitem', { name: /Панели одна над другой/ }))).toBe(false);
    first.unmount();

    const second = render(<MenuBar onAction={vi.fn()} showHidden bookmarks={[]} orientation="stacked" />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    expect(checkedMark(second.getByRole('menuitem', { name: /^Панели рядом/ }))).toBe(true);
    expect(checkedMark(second.getByRole('menuitem', { name: /Показывать скрытые/ }))).toBe(true);
    second.unmount();

    const third = render(<MenuBar onAction={vi.fn()} showHidden={false} bookmarks={[]} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    expect(checkedMark(third.getByRole('menuitem', { name: /Показывать скрытые/ }))).toBe(false);
  });

  it('свой набор и настройка состава шлют свои действия (TC 3.6 шаг 2)', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Свой набор колонок/ }));
    expect(onAction).toHaveBeenCalledWith('panel.columns-custom', ['Вид', 'Свой набор колонок']);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Настроить колонки…/ }));
    expect(onAction).toHaveBeenCalledWith('settings.columns', ['Вид', 'Настроить колонки…']);
  });

  // TC 1.6: донорская опция меню Show стоит без сочетания клавиш
  // (.sandbox/tc-help/only_selected.htm), поэтому пункт обязан быть единственным
  // входом — подсказка клавиш в нём означала бы выдуманное сочетание. Подпись
  // сверяется целиком: по ней пользователь узнаёт привычный пункт меню.
  it('пункт «Только выделенные» шлёт своё действие и держит флажок у состояния', () => {
    const onAction = vi.fn();
    const first = render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    const item = first.getByRole('menuitem', { name: 'Только выделенные' });
    expect(item.textContent).not.toContain('Ctrl');
    expect(checkedMark(item)).toBe(false);

    fireEvent.click(item);
    expect(onAction).toHaveBeenCalledWith('view.selectedOnly', ['Вид', 'Только выделенные']);
    first.unmount();

    const second = render(<MenuBar onAction={onAction} showHidden bookmarks={[]} selectedOnly />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    expect(checkedMark(second.getByRole('menuitem', { name: 'Только выделенные' }))).toBe(true);
  });

  // TC 3.2, #331 шаг 1: у быстрого просмотра есть и клавиша, и пункт. Сочетание напечатано
  // в меню — пользователь сверяет привычку по подсказке; флажок обязан следовать за
  // состоянием приложения, иначе пункт расходится с `Ctrl+Q`.
  it('пункт «Быстрый просмотр» шлёт своё действие, печатает клавишу и держит флажок', () => {
    const onAction = vi.fn();
    const first = render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    const item = first.getByRole('menuitem', { name: /Быстрый просмотр/ });
    expect(item.textContent).toContain('Ctrl+Q');
    expect(checkedMark(item)).toBe(false);

    fireEvent.click(item);
    expect(onAction).toHaveBeenCalledWith('view.quickView', ['Вид', 'Быстрый просмотр']);
    first.unmount();

    const second = render(<MenuBar onAction={onAction} showHidden bookmarks={[]} quickView />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    expect(checkedMark(second.getByRole('menuitem', { name: /Быстрый просмотр/ }))).toBe(true);
  });

  // TC 3.2, #331 (в): отдельное окно — соседний пункт с собственной клавишей и собственным
  // флажком. Открытый док не должен отмечать окно и наоборот: иначе пункт врёт о состоянии.
  it('пункт «Отдельное окно быстрого просмотра» шлёт своё действие и держит свой флажок', () => {
    const onAction = vi.fn();
    const first = render(<MenuBar onAction={onAction} showHidden bookmarks={[]} quickView />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    const item = first.getByRole('menuitem', { name: /^Отдельное окно быстрого просмотра/ });
    expect(item.textContent).toContain('Ctrl+Shift+Q');
    // Док открыт, окно закрыто: флажок обязан остаться у первого пункта, а не у второго.
    expect(checkedMark(item)).toBe(false);
    expect(checkedMark(first.getByRole('menuitem', { name: /Быстрый просмотр/ }))).toBe(true);

    fireEvent.click(item);
    expect(onAction).toHaveBeenCalledWith('view.quickWindow', ['Вид', 'Отдельное окно быстрого просмотра']);
    first.unmount();

    const second = render(<MenuBar onAction={onAction} showHidden bookmarks={[]} quickWindow />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    expect(checkedMark(second.getByRole('menuitem', { name: /^Отдельное окно быстрого просмотра/ }))).toBe(true);
    expect(checkedMark(second.getByRole('menuitem', { name: /Быстрый просмотр/ }))).toBe(false);
  });

  // Строка 3.7 (заказ 07.12): закрытие активной панели живёт в подменю «Панели» рядом с
  // «Две панели»/«Одна панель». Сочетания клавиш у команды нет ни у донора, ни у нас,
  // поэтому подсказка в пункте означала бы выдуманное сочетание.
  it('подменю «Панели» даёт закрытие активной панели', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Панели' }));
    const item = screen.getByRole('menuitem', { name: 'Закрыть активную панель' });
    expect(item.textContent).not.toContain('Ctrl');
    expect(item.textContent).not.toContain('Alt');

    fireEvent.click(item);
    expect(onAction).toHaveBeenCalledWith('view.closeActivePanel', ['Вид', 'Панели', 'Закрыть активную панель']);
  });

  // Донорский «Quit» — последний пункт меню Files («Menu Files … Quit»,
  // `.sandbox/tc-help/menu_files.htm`), а `Alt+F4` донор называет клавишей выхода только
  // для Windows («File operations … ALT+F4 Exit», `.sandbox/tc-help/menu_fileoperations.htm`).
  // `currentPlatform()` читает `navigator.userAgent`, а jsdom отдаёт свою строку без имён
  // платформ, поэтому тест обязан ставить её сам — иначе он утверждает ветку `unknown`.
  it('пункт «Закрыть» печатает Alt+F4 на Windows и шлёт выход', () => {
    const onAction = vi.fn();
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      configurable: true,
    });
    try {
      render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Файл' }));
      const item = screen.getByRole('menuitem', { name: /^Закрыть/ });
      expect(item.textContent).toContain('Alt+F4');

      fireEvent.click(item);
      expect(onAction).toHaveBeenCalledWith('file.quit', ['Файл', 'Закрыть']);
    } finally {
      Reflect.deleteProperty(navigator, 'userAgent');
    }
  });

  it('вне Windows пункт «Закрыть» остаётся живым, но без донорской клавиши', () => {
    const onAction = vi.fn();
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15',
      configurable: true,
    });
    try {
      render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Файл' }));
      const item = screen.getByRole('menuitem', { name: /^Закрыть/ });
      expect(item.textContent).not.toContain('Alt+F4');

      fireEvent.click(item);
      expect(onAction).toHaveBeenCalledWith('file.quit', ['Файл', 'Закрыть']);
    } finally {
      Reflect.deleteProperty(navigator, 'userAgent');
    }
  });
});

/// Пункты ширины дока (TC 3.2, #331 (г)). У команд нет горячей клавиши, меню — единственный
/// вход, поэтому здесь проверяется, что пункт показывает состояние, а не притворяется
/// живым: «Сохранить» бессмысленно, пока док не передвинули, «Вернуть» — пока ничего не
/// закреплено.
describe('пункты ширины дока в меню «Вид» (TC 3.2, #331 (г))', () => {
  it('без перетащенной и без сохранённой ширины оба пункта недоступны', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    expect(screen.getByRole('menuitem', { name: /Сохранить ширину дока/ })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: /Вернуть ширину дока/ })).toBeDisabled();
  });

  it('живое число включает сохранение, но не снятие', () => {
    const onAction = vi.fn();
    render(
      <MenuBar onAction={onAction} showHidden bookmarks={[]} quickViewWidth={440} quickViewWidthSaved={null} />,
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    expect(screen.getByRole('menuitem', { name: /Сохранить ширину дока/ })).not.toBeDisabled();
    expect(screen.getByRole('menuitem', { name: /Вернуть ширину дока/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('menuitem', { name: /Сохранить ширину дока/ }));
    expect(onAction).toHaveBeenCalledWith('view.saveQuickViewWidth', ['Вид', 'Сохранить ширину дока']);
  });

  it('сохранённое число включает снятие, даже если док вернулся к панели', () => {
    const onAction = vi.fn();
    render(
      <MenuBar onAction={onAction} showHidden bookmarks={[]} quickViewWidth={null} quickViewWidthSaved={437} />,
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    expect(screen.getByRole('menuitem', { name: /Сохранить ширину дока/ })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: /Вернуть ширину дока/ })).not.toBeDisabled();
    fireEvent.click(screen.getByRole('menuitem', { name: /Вернуть ширину дока/ }));
    expect(onAction).toHaveBeenCalledWith('view.resetQuickViewWidth', ['Вид', 'Вернуть ширину дока по панели']);
  });
});

/// Пункты положения окна (TC 3.2, #331 (г) шаг 2). Донорская команда одна
/// (`Configuration/Save position`), у нас к ней добавлен сброс: после переподключения
/// мониторов сохранённые подписи остаются в хранилище, и снимать их обязан кто-то в меню.
describe('пункты «Сохранить положение окна» и «Забыть сохранённые положения окон»', () => {
  it('без сохранённых записей сброс туго, сохранение активно', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    expect(screen.getByRole('menuitem', { name: /Сохранить положение окна/ })).not.toBeDisabled();
    expect(screen.getByRole('menuitem', { name: /Забыть сохранённые положения/ })).toBeDisabled();
  });

  it('сохранённая запись включает сброс, и оба пункта вызывают свои команды', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} windowGeometryCount={2} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    expect(screen.getByRole('menuitem', { name: /Забыть сохранённые положения/ })).not.toBeDisabled();
    fireEvent.click(screen.getByRole('menuitem', { name: /Сохранить положение окна/ }));
    expect(onAction).toHaveBeenCalledWith('view.saveWindowGeometry', ['Вид', 'Сохранить положение окна']);
    // Клик по пункту закрывает раскрывшийся список — то же поведение донора, поэтому второй
    // вход открывается заново; проверка без этого клика читала бы закрытое меню.
    fireEvent.click(screen.getByRole('menuitem', { name: 'Вид' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Забыть сохранённые положения/ }));
    expect(onAction).toHaveBeenCalledWith('view.forgetWindowGeometries', [
      'Вид',
      'Забыть сохранённые положения окон',
    ]);
  });
});

// WINSCP 1.5: донор держит переходы в подменю «Go To» обеих панелей
// (https://winscp.net/eng/docs/ui_commander_menu). Здесь меню одно, и пункты не тухнут:
// отказ называет приложение журналом, поэтому проверка видит маршрут действия, а не флаг.
describe('меню «Перейти» (WINSCP 1.5)', () => {
  it('печатает донорские клавиши перехода', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Перейти' }));
    expect(screen.getByText('Backspace')).toBeTruthy();
    expect(screen.getByText('Ctrl+.')).toBeTruthy();
  });

  it('не печатает донорскую клавишу там, где она занята', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Перейти' }));
    // `Ctrl+\` у донора — «Root Directory», но здесь её занял возврат закреплённой вкладки,
    // `Ctrl+H` — скрытые файлы. Обещание занятой клавиши учило бы неверному жесту.
    expect(screen.queryByText('Ctrl+\\')).toBeNull();
    expect(screen.queryByText('Ctrl+H')).toBeNull();
  });

  it('шлёт четыре перехода своим действиям', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Перейти' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /На уровень вверх/ }));
    expect(onAction).toHaveBeenCalledWith('goto.parent', ['Перейти', 'На уровень вверх']);

    onAction.mockClear();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Перейти' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /В корень/ }));
    expect(onAction).toHaveBeenCalledWith('goto.root', ['Перейти', 'В корень']);

    onAction.mockClear();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Перейти' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Домашняя папка/ }));
    expect(onAction).toHaveBeenCalledWith('goto.home', ['Перейти', 'Домашняя папка']);

    onAction.mockClear();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Перейти' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Путь из другой панели/ }));
    expect(onAction).toHaveBeenCalledWith('goto.other', ['Перейти', 'Путь из другой панели']);
  });
});

// WINSCP 1.9: переключатель режима обязан отличаться от однократной команды — и печатью
// донорской клавиши, и флажком состояния. Соседний «Синхронизировать» (синхронизация файлов)
// остаётся без флажка: иначе пункт врёт, что файлы уже синхронизированы.
describe('пункт «Синхронизировать навигацию панелей» (WINSCP 1.9)', () => {
  const openItem = () => {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    return screen.getByRole('menuitem', { name: /^Синхронизировать навигацию панелей/ });
  };

  it('печатает донорскую клавишу и шлёт своё действие', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    const item = openItem();
    expect(item.textContent).toContain('Ctrl+Alt+B');
    expect(checkedMark(item)).toBe(false);
    // Соседний пункт файлов синхронизации не помечен: флажок принадлежит только режиму.
    expect(checkedMark(screen.getByRole('menuitem', { name: /^Синхронизировать$/ }))).toBe(false);

    fireEvent.click(item);
    expect(onAction).toHaveBeenCalledWith('panel.syncBrowse', ['Команды', 'Синхронизировать навигацию панелей']);
  });

  it('флажок стоит только при включённом режиме', () => {
    const onAction = vi.fn();
    const off = render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);
    expect(checkedMark(openItem())).toBe(false);
    off.unmount();

    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} syncBrowse />);
    expect(checkedMark(openItem())).toBe(true);
    expect(checkedMark(screen.getByRole('menuitem', { name: /^Синхронизировать$/ }))).toBe(false);
  });
});

// WINSCP 1.7: у донора «Open in PuTTY (Ctrl+P)» стоит сразу за «Open Terminal (Shift+Ctrl+T)»,
// поэтому внешний клиент — сосед штатного терминала в том же меню, а не пункт панели.
describe('пункт «Открыть в SSH-клиенте» (WINSCP 1.7)', () => {
  const openItem = () => {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Команды' }));
    return screen.getByRole('menuitem', { name: /^Открыть в SSH-клиенте/ });
  };

  it('печатает Ctrl+P и шлёт действие внешнего клиента', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    const item = openItem();
    expect(item.textContent).toContain('Ctrl+P');
    expect(checkedMark(item)).toBe(false);

    fireEvent.click(item);
    expect(onAction).toHaveBeenCalledWith('panel.sshClient', ['Команды', 'Открыть в SSH-клиенте']);
  });

  it('держит пункт соседом штатного терминала', () => {
    render(<MenuBar onAction={vi.fn()} showHidden bookmarks={[]} />);

    const item = openItem();
    const items = screen.getAllByRole('menuitem');
    const terminal = screen.getByRole('menuitem', { name: /^Открыть терминал/ });
    // Соседство по DOM, а не по названию: перестановка пунктов местами — тот же донорский промах.
    expect(items.indexOf(item)).toBe(items.indexOf(terminal) + 1);
  });
});

// TC 1.11: у донора «Calculate occupied space» стоит сразу за «Properties»
// (`.sandbox/tc-help/menu_files.htm`), поэтому соседство проверяется по порядку пунктов,
// а не по списку названий: перестановка местами донорский промах не меняет.
describe('пункт «Подсчитать занимаемое место» (TC 1.11)', () => {
  const openItem = () => {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Файл' }));
    return screen.getByRole('menuitem', { name: /^Подсчитать занимаемое место/ });
  };

  it('печатает Ctrl+L и шлёт действие подсчёта', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    const item = openItem();
    expect(item.textContent).toContain('Ctrl+L');
    expect(checkedMark(item)).toBe(false);

    fireEvent.click(item);
    expect(onAction).toHaveBeenCalledWith('file.space', ['Файл', 'Подсчитать занимаемое место…']);
  });

  it('держит пункт соседом «Свойств»', () => {
    render(<MenuBar onAction={vi.fn()} showHidden bookmarks={[]} />);

    const item = openItem();
    const items = screen.getAllByRole('menuitem');
    const properties = screen.getByRole('menuitem', { name: /^Свойства/ });
    expect(items.indexOf(item)).toBe(items.indexOf(properties) + 1);
  });
});

// TC 1.12: донор держит блок сумм перед «Quit» и ускорителя не называет
// (`.sandbox/tc-help/menu_files.htm`, `dlg_verifysfv.htm`), поэтому порядок проверяется
// по соседям, а отсутствие клавиши — по тексту пункта.
describe('пункт «Проверить контрольные суммы…» (TC 1.12)', () => {
  const openItem = () => {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Файл' }));
    return screen.getByRole('menuitem', { name: /^Проверить контрольные суммы/ });
  };

  it('шлёт действие сверки без печати ускорителя', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    const item = openItem();
    expect(item.textContent).toBe('Проверить контрольные суммы…');
    expect(checkedMark(item)).toBe(false);

    fireEvent.click(item);
    expect(onAction).toHaveBeenCalledWith('file.verifyChecksums', ['Файл', 'Проверить контрольные суммы…']);
  });

  it('держит пункт соседом «Хеша» и перед «Закрыть»', () => {
    render(<MenuBar onAction={vi.fn()} showHidden bookmarks={[]} />);

    const item = openItem();
    const items = screen.getAllByRole('menuitem');
    const hash = screen.getByRole('menuitem', { name: /^Хеш SHA-256/ });
    const quit = screen.getByRole('menuitem', { name: 'Закрыть' });
    // Между хешем и сверкой встал подменю-родитель «Создать список сумм»: у него нет
    // действия, поэтому соседом по `menuitem` считается именно он.
    const builder = screen.getByRole('menuitem', { name: /^Создать список сумм/ });
    expect(items.indexOf(builder)).toBe(items.indexOf(hash) + 1);
    expect(items.indexOf(item)).toBe(items.indexOf(builder) + 1);
    expect(items.indexOf(quit)).toBeGreaterThan(items.indexOf(item));

    // Разделитель перед «Закрыть» — часть донорской группы, и по `menuitem` он не
    // виден: перестановка пункта и разделителя местами остаётся незамеченной, пока
    // проверка читает только роли «пункт» (мутконтроль серии 203, кейс m04).
    const nodes = Array.from(screen.getByRole('menu').children);
    const at = nodes.indexOf(item.parentElement as HTMLElement);
    expect(nodes[at + 1]?.getAttribute('role')).toBe('separator');
    expect(nodes[at + 2]?.textContent).toContain('Закрыть');
  });
});

// TC 1.12: «Create Checksum File(s) (CRC32, MD5, SHA1)...» — метод выбирается пунктом,
// а не полем диалога (`menu_files.htm`), поэтому порядок и подписи проверяются здесь.
describe('подменю «Создать список сумм» (TC 1.12)', () => {
  const openSubmenu = () => {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Файл' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Создать список сумм/ }));
  };

  it('метод шлёт действие с идентификатором в хвосте', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    openSubmenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'MD5' }));
    expect(onAction).toHaveBeenCalledWith('file.checksumList:md5', [
      'Файл',
      'Создать список сумм',
      'MD5',
    ]);
  });

  it('CRC32 подписывается форматом будущего списка', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    openSubmenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'CRC32 (SFV)' }));
    expect(onAction).toHaveBeenCalledWith('file.checksumList:crc32', [
      'Файл',
      'Создать список сумм',
      'CRC32 (SFV)',
    ]);
  });

  it('перечисляет пять методов в порядке таблицы и не шлёт действия с родителя', () => {
    const onAction = vi.fn();
    render(<MenuBar onAction={onAction} showHidden bookmarks={[]} />);

    openSubmenu();
    const labels = screen.getAllByRole('menuitem').map((node) => node.textContent ?? '');
    const builder = labels.findIndex((label) => label.startsWith('Создать список сумм'));
    expect(labels.slice(builder + 1, builder + 6)).toEqual([
      'CRC32 (SFV)',
      'MD5',
      'SHA-1',
      'SHA-256',
      'SHA-512',
    ]);
    // Родитель только раскрывает список: действие с него запустило бы расчёт без метода.
    expect(onAction).not.toHaveBeenCalled();
  });
});

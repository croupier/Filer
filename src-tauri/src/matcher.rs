//! Сопоставление имени файла с запросом строки поиска.
//!
//! Запрос живёт в трёх местах: локальный фильтр каталога, скрипт удалённого
//! листинга (awk на сервере) и демо-фильтр фронтенда. Если семантика разойдётся,
//! одна и та же строка начнёт находить разное содержимое в локальной и SSH-панели,
//! поэтому разбор запроса и сам предикат собраны здесь в одном месте.
//!
//! Правила как в Total Commander: запрос без мета-символов остаётся подстрокой,
//! запрос с `*`, `?` или `[...]` — маской, которая обязана покрыть имя целиком.
//! Разделитель нескольких масок — `;`.

/// Символы, после которых запрос перестаёт быть подстрокой и становится маской.
pub(crate) const GLOB_METACHARS: [char; 3] = ['*', '?', '['];

/// Разделитель масок: `;` выбран вместо пробела, потому что пробел — законная
/// часть имени (`годовой отчёт.docx`), а `;` в именах файлов редок.
pub(crate) const PATTERN_SEPARATOR: char = ';';

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Pattern {
    /// Подстрока без учёта регистра: старое поведение фильтра.
    Substring(String),
    /// Маска без учёта регистра, совпадает со всем именем целиком.
    Glob(String),
}

impl Pattern {
    /// Имя уже приведено к нижнему регистру — регистр снимается один раз на
    /// имени, а не на каждом шаге сопоставления.
    fn matches(&self, name: &str) -> bool {
        match self {
            Pattern::Substring(needle) => name.contains(needle.as_str()),
            Pattern::Glob(glob) => glob_matches(glob, name),
        }
    }

    /// Представление в POSIX ERE — для `awk` на удалённой стороне, где своего
    /// разбора масок нет. Сравнение идёт с `tolower($0)`, поэтому сюда попадает
    /// уже lowercased-паттерн.
    fn to_ere(&self) -> String {
        match self {
            Pattern::Substring(needle) => format!(".*{}.*", escape_ere(needle)),
            Pattern::Glob(glob) => format!("^{}$", glob_to_ere(glob)),
        }
    }
}

/// Разбирает строку поиска в набор предикатов. Пустой список означает «фильтра
/// нет»: так ведут себя пустая строка, строка из пробелов и строка из одних
/// разделителей — иначе панель показывала бы пустой список вместо содержимого.
pub(crate) fn parse_query(query: &str) -> Vec<Pattern> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    trimmed
        .split(PATTERN_SEPARATOR)
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(|part| {
            let lowered = part.to_lowercase();
            if part.chars().any(|ch| GLOB_METACHARS.contains(&ch)) {
                Pattern::Glob(lowered)
            } else {
                Pattern::Substring(lowered)
            }
        })
        .collect()
}

/// Любой предикат достаточно для совпадения: `*.rs;*.md` находит оба типа.
pub(crate) fn matches_name(name: &str, patterns: &[Pattern]) -> bool {
    if patterns.is_empty() {
        return true;
    }
    let lowered = name.to_lowercase();
    patterns.iter().any(|pattern| pattern.matches(&lowered))
}

/// Тот же предикат в виде ERE для серверного `awk`. Пустая строка — фильтр не
/// задан, скрипт обязан пропускать все имена.
pub(crate) fn to_ere(patterns: &[Pattern]) -> String {
    patterns
        .iter()
        .map(Pattern::to_ere)
        .collect::<Vec<_>>()
        .join("|")
}

/// Итеративный glob: сопоставляет маску с уже lowercased именем.
///
/// Собран вручную, а не через регулярки: `regex` в зависимостях нет, а серверный
/// `find -iname` и PowerShell `-like` тоже работают по fnmatch-семантике, поэтому
/// ловушка незакрытой скобки и пустого класса здесь решается так же, а не «как
/// решит диалект регулярок».
pub(crate) fn glob_matches(pattern: &str, name: &str) -> bool {
    let pattern: Vec<char> = pattern.chars().collect();
    let name: Vec<char> = name.chars().collect();
    let mut p = 0usize;
    let mut n = 0usize;
    // Позиция последней `*` и индекс имени, с которого она начала совпадение, —
    // нужны для отката: жадная звезда отдаёт символ по одному, как fnmatch.
    let mut star: Option<(usize, usize)> = None;

    while n < name.len() {
        if p < pattern.len() {
            // Звезду нельзя «пройти» как обычный шаг: она может съесть ноль
            // символов сейчас и столько же позже, поэтому её позиция
            // запоминается, а откат к ней происходит при первом несовпадении.
            if pattern[p] == '*' {
                star = Some((p, n));
                p += 1;
                continue;
            }
            if let Some(next) = match_one(&pattern, p, name[n]) {
                p = next;
                n += 1;
                continue;
            }
        }
        match star {
            Some((star_pattern, star_name)) => {
                let resumed = star_name + 1;
                star = Some((star_pattern, resumed));
                p = star_pattern + 1;
                n = resumed;
            }
            None => return false,
        }
    }
    // Хвост маски должен съедаться звёздами полностью: `a*` к `a` подходит, `a*b` — нет.
    pattern[p..].iter().all(|ch| *ch == '*')
}

/// Один шаг маски против одного символа имени. Возвращает индекс после шага.
/// `*` сюда не попадает: её съедает откат в `glob_matches`, потому что звезда
/// не привязана к одному символу.
fn match_one(pattern: &[char], p: usize, ch: char) -> Option<usize> {
    match pattern[p] {
        '?' => Some(p + 1),
        '[' => match read_class(pattern, p) {
            Some(class) => {
                let hit = in_class(pattern, class.content, ch);
                (hit != class.negated).then_some(class.after)
            }
            // Незакрытая скобка — не класс, а обычный символ имени.
            None => (pattern[p] == ch).then_some(p + 1),
        },
        other => (other == ch).then_some(p + 1),
    }
}

struct Class {
    /// Границы содержимого класса в `pattern`: `[content_start..content_end]`.
    content: (usize, usize),
    negated: bool,
    /// Индекс сразу после закрывающей `]`.
    after: usize,
}

/// Разбирает класс `[...]`, начинающийся в `pattern[from]`.
///
/// `!` и `^` после открывающей скобки инвертируют класс (обе формы принимает и
/// fnmatch, и ERE-традиция). Первая `]` внутри содержимого — литерал, как в
/// POSIX: иначе маска `[]` никогда не сопоставилась бы с именем в квадратных
/// скобках.
fn read_class(pattern: &[char], from: usize) -> Option<Class> {
    let mut start = from + 1;
    if start >= pattern.len() {
        return None;
    }
    let negated = matches!(pattern[start], '!' | '^');
    if negated {
        start += 1;
    }
    // Пустой класс не разрешён: `[]` и `[^]` — незакрытая скобка.
    if start >= pattern.len() {
        return None;
    }
    let mut end = start + 1;
    while end < pattern.len() {
        if pattern[end] == ']' {
            return Some(Class {
                content: (start, end),
                negated,
                after: end + 1,
            });
        }
        end += 1;
    }
    None
}

/// Содержимое класса — набор символов и диапазонов `a-z`.
fn in_class(pattern: &[char], content: (usize, usize), ch: char) -> bool {
    let (from, to) = content;
    let mut i = from;
    while i < to {
        // Диапазон: символ, `-`, символ, причём третий символ ещё внутри класса.
        // `a-]` диапазоном не считается: закрывающая скобка границей быть не может.
        if i + 2 < to && pattern[i + 1] == '-' && pattern[i + 2] != ']' {
            if pattern[i] <= ch && ch <= pattern[i + 2] {
                return true;
            }
            i += 3;
            continue;
        }
        if pattern[i] == ch {
            return true;
        }
        i += 1;
    }
    false
}

/// Экранирует литералы для ERE: всё, что не является мета-символом, проходит как есть.
fn escape_ere(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 4);
    for ch in text.chars() {
        if is_ere_metachar(ch) {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn is_ere_metachar(ch: char) -> bool {
    matches!(
        ch,
        '\\' | '.' | '+' | '*' | '?' | '[' | ']' | '(' | ')' | '{' | '}' | '|' | '^' | '$'
    )
}

/// Перевод маски в ERE. `*` и `?` становятся `.*` и `.`, класс переносится,
/// остальное экранируется, поэтому `отчёт.2026` не превращается в «любую точку».
fn glob_to_ere(glob: &str) -> String {
    let chars: Vec<char> = glob.chars().collect();
    let mut out = String::with_capacity(glob.len() + 4);
    let mut i = 0usize;
    while i < chars.len() {
        match chars[i] {
            '*' => {
                out.push_str(".*");
                i += 1;
            }
            '?' => {
                out.push('.');
                i += 1;
            }
            '[' => match read_class(&chars, i) {
                Some(class) => {
                    out.push('[');
                    if class.negated {
                        out.push('^');
                    }
                    for &ch in &chars[class.content.0..class.content.1] {
                        // Внутри скобки из ERE-синтаксиса значимы только `]` в
                        // начале (разобрана выше) и `\`.
                        if ch == '\\' {
                            out.push('\\');
                        }
                        out.push(ch);
                    }
                    out.push(']');
                    i = class.after;
                }
                None => {
                    out.push_str("\\[");
                    i += 1;
                }
            },
            other => {
                if is_ere_metachar(other) {
                    out.push('\\');
                }
                out.push(other);
                i += 1;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn patterns(query: &str) -> Vec<Pattern> {
        parse_query(query)
    }

    #[test]
    fn empty_query_keeps_everything() {
        for query in ["", "   ", ";", " ;; "] {
            assert!(patterns(query).is_empty(), "{query:?} разобран как фильтр");
            assert!(matches_name("любой.txt", &patterns(query)));
        }
    }

    #[test]
    fn plain_query_stays_a_substring() {
        let list = patterns("отч");
        assert_eq!(list, vec![Pattern::Substring("отч".to_string())]);
        assert!(matches_name("годовой ОТЧЁТ.docx", &list));
        assert!(!matches_name("смета.xlsx", &list));
    }

    #[test]
    fn star_filters_whole_name_and_finds_everything_alone() {
        let all = patterns("*");
        assert!(matches_name("без расширения", &all));
        assert!(matches_name(".hidden", &all));
        let rs = patterns("*.rs");
        assert!(matches_name("main.rs", &rs));
        // Под строку, а не внутрь имени: этого в масках быть не должно.
        assert!(!matches_name("main.rs.bak", &rs));
        assert!(!matches_name("main.Rust", &rs));
    }

    #[test]
    fn question_mark_and_classes_follow_fnmatch() {
        assert!(matches_name("img1.png", &patterns("img?.png")));
        assert!(!matches_name("img12.png", &patterns("img?.png")));
        assert!(matches_name("part2.log", &patterns("part[0-9].log")));
        assert!(!matches_name("partA.log", &patterns("part[0-9].log")));
        assert!(matches_name("partA.log", &patterns("part[!0-9].log")));
        assert!(!matches_name("part2.log", &patterns("part[!0-9].log")));
    }

    #[test]
    fn broken_brackets_stay_literal_characters() {
        let unclosed = patterns("a[b");
        assert!(matches_name("a[b", &unclosed));
        assert!(!matches_name("ab", &unclosed));
        let empty_class = patterns("a[]b");
        assert!(matches_name("a[]b", &empty_class));
    }

    #[test]
    fn semicolon_lists_alternative_masks() {
        let list = patterns("*.rs ; *.md");
        assert!(matches_name("lib.rs", &list));
        assert!(matches_name("READ.MD", &list));
        assert!(!matches_name("notes.txt", &list));
    }

    #[test]
    fn mask_is_case_insensitive_for_cyrillic() {
        let list = patterns("Отчёт*.docx");
        assert!(matches_name("Отчёт 2026.DOCX", &list));
        assert!(matches_name("отчёт.docx", &list));
        // Маска привязана к началу имени, а не ищет его внутри: регистр снимается,
        // границы слова — нет.
        assert!(!matches_name("годовой отчёт 2026.DOCX", &list));
    }

    #[test]
    fn backtracking_handles_several_stars() {
        let list = patterns("*a*b*c*");
        assert!(matches_name("xxaYbZc", &list));
        assert!(!matches_name("xxaYbZ", &list));
        // Звёзды в начале и в конце не ломают откат к предыдущей звезде.
        assert!(matches_name("abaca", &patterns("*a*a")));
    }

    #[test]
    fn ere_keeps_the_same_meaning() {
        assert_eq!(to_ere(&patterns("")), "");
        assert_eq!(to_ere(&patterns("a.b")), ".*a\\.b.*");
        assert_eq!(to_ere(&patterns("*.rs")), "^.*\\.rs$");
        assert_eq!(to_ere(&patterns("a?c")), "^a.c$");
        assert_eq!(to_ere(&patterns("[0-9]*")), "^[0-9].*$");
        assert_eq!(to_ere(&patterns("[!0-9]*")), "^[^0-9].*$");
        assert_eq!(to_ere(&patterns("*.log;*.txt")), "^.*\\.log$|^.*\\.txt$");
        assert_eq!(to_ere(&patterns("a[b")), "^a\\[b$");
    }
}

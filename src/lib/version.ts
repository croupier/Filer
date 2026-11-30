import pkg from '../../package.json';

/**
 * Версия приложения берётся из `package.json`: тот же номер `tauri build`
 * кладёт в манифест бандла (`src-tauri/tauri.conf.json` повышается вместе с
 * ним), а релиз закрепляется тегом `v<версия>`. Собственная строка в
 * интерфейсе расходилась бы с тегом при каждом повышении версии.
 */
export const APP_VERSION: string = pkg.version;

export type PanelSide = 'left' | 'right';

export type LogLevel = 'info' | 'success' | 'warning' | 'error';

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number | null;
  modified: number | null;
  readOnly: boolean;
  extension: string | null;
  unavailable: boolean;
}

export interface PanelSelection {
  path: string;
  entries: FileEntry[];
}

export interface LogEntry {
  id: number;
  time: string;
  level: LogLevel;
  message: string;
}

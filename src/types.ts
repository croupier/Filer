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

/// Имя, уже занятое в приёмнике: результат пред-проверки перед копированием.
export interface Conflict {
  name: string;
  source: string;
  target: string;
  targetIsDir: boolean;
}

export interface LogEntry {
  id: number;
  time: string;
  level: LogLevel;
  message: string;
}

/// Зеркало Rust-enum `Task`: сериализуется как {"kind": "...", ...полей}.
export type Task =
  | { kind: 'copy'; sources: string[]; destination: string }
  | { kind: 'move'; sources: string[]; destination: string }
  | { kind: 'rename'; from: string; to: string }
  | { kind: 'mkdir'; path: string }
  | { kind: 'touch'; path: string }
  | { kind: 'delete'; paths: string[]; permanent: boolean }
  | { kind: 'hash'; paths: string[]; algorithm: string }
  | { kind: 'reveal'; path: string };

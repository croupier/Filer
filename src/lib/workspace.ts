export const WORKSPACE_KEY = 'filer.workspace.v1';
export const WORKSPACE_TAB_LIMIT = 20;

export interface WorkspacePanel {
  paths: string[];
  active: number;
}

export interface WorkspaceState {
  left: WorkspacePanel;
  right: WorkspacePanel;
}

export interface WorkspaceTab {
  path: string;
  active: boolean;
}

export function emptyWorkspace(): WorkspaceState {
  return { left: { paths: [], active: 0 }, right: { paths: [], active: 0 } };
}

function parsePanel(value: unknown): WorkspacePanel | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as { paths?: unknown; active?: unknown };
  if (!Array.isArray(candidate.paths)) return null;
  const paths = candidate.paths
    .filter((path): path is string => typeof path === 'string' && path.length > 0 && !path.includes('\0'))
    .slice(0, WORKSPACE_TAB_LIMIT);
  if (paths.length === 0) return null;
  const active = typeof candidate.active === 'number' && Number.isInteger(candidate.active)
    ? Math.max(0, Math.min(candidate.active, paths.length - 1))
    : 0;
  return { paths, active };
}

export function parseWorkspace(value: unknown): WorkspaceState | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as { left?: unknown; right?: unknown };
  const left = parsePanel(candidate.left);
  const right = parsePanel(candidate.right);
  return left && right ? { left, right } : null;
}

export function updateWorkspacePanel(
  workspace: WorkspaceState,
  side: 'left' | 'right',
  tabs: WorkspaceTab[],
): WorkspaceState {
  if (tabs.length === 0) return workspace;
  const paths = tabs.slice(0, WORKSPACE_TAB_LIMIT).map((tab) => tab.path);
  const active = Math.max(0, tabs.findIndex((tab) => tab.active));
  const previous = workspace[side];
  if (previous.paths.length === paths.length
    && previous.paths.every((path, index) => path === paths[index])
    && previous.active === active) {
    return workspace;
  }
  return { ...workspace, [side]: { paths, active } };
}

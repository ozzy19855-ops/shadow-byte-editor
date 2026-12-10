import { applyPatch, isEmptyPatch, mergePatches, type Patch } from "./patch";
import type { Project } from "./model";

export interface Command {
  label: string;
  patch: Patch;
  /** Consecutive commands sharing a key within the window collapse into one undo step. */
  coalesceKey?: string;
  at: number;
}

export interface History {
  past: Command[];
  future: Command[];
}

export const HISTORY_LIMIT = 500;
export const COALESCE_WINDOW_MS = 700;

export const emptyHistory = (): History => ({ past: [], future: [] });

export function commit(project: Project, history: History, cmd: Command): { project: Project; history: History } {
  if (isEmptyPatch(cmd.patch)) return { project, history };
  const next = applyPatch(project, cmd.patch, "forward");
  const top = history.past[history.past.length - 1];
  let past: Command[];
  if (top && cmd.coalesceKey && top.coalesceKey === cmd.coalesceKey && cmd.at - top.at <= COALESCE_WINDOW_MS) {
    const merged: Command = { ...top, patch: mergePatches(top.patch, cmd.patch), at: cmd.at };
    past = [...history.past.slice(0, -1), merged];
  } else {
    past = [...history.past, cmd];
    if (past.length > HISTORY_LIMIT) past = past.slice(past.length - HISTORY_LIMIT);
  }
  return { project: next, history: { past, future: [] } };
}

export function undo(project: Project, history: History): { project: Project; history: History; label?: string } {
  const cmd = history.past[history.past.length - 1];
  if (!cmd) return { project, history };
  return {
    project: applyPatch(project, cmd.patch, "backward"),
    history: { past: history.past.slice(0, -1), future: [cmd, ...history.future] },
    label: cmd.label,
  };
}

export function redo(project: Project, history: History): { project: Project; history: History; label?: string } {
  const cmd = history.future[0];
  if (!cmd) return { project, history };
  return {
    project: applyPatch(project, cmd.patch, "forward"),
    history: { past: [...history.past, cmd], future: history.future.slice(1) },
    label: cmd.label,
  };
}

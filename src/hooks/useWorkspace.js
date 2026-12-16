import { useContext } from 'react';
import {
  KeypadStateContext,
  LedgerStateContext,
  UiStateContext,
  WorkspaceActionsContext
} from '../context/workspaceContexts';

export function useKeypadContext() {
  return useContext(KeypadStateContext);
}

export function useLedgerState() {
  return useContext(LedgerStateContext);
}

export function useUiState() {
  return useContext(UiStateContext);
}

/**
 * @deprecated Subscribes to all three state contexts and re-renders on keypad taps.
 * Prefer `useKeypadContext()`, `useLedgerState()`, or `useUiState()`.
 */
export function useWorkspaceState() {
  const keypad = useContext(KeypadStateContext);
  const ledger = useContext(LedgerStateContext);
  const ui = useContext(UiStateContext);
  if (!keypad && !ledger && !ui) return null;
  return { ...keypad, ...ledger, ...ui };
}

export function useWorkspaceActions() {
  return useContext(WorkspaceActionsContext);
}

import { useContext } from 'react';
import { WorkspaceActionsContext, WorkspaceStateContext } from '../context/workspaceContexts';

export function useWorkspaceState() {
  return useContext(WorkspaceStateContext);
}

export function useWorkspaceActions() {
  return useContext(WorkspaceActionsContext);
}

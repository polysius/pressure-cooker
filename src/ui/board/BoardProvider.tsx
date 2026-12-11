// Owns the store and keeps it in step with the Board: one snapshot, then the WebSocket event stream.
import { createContext, useContext, useEffect, useReducer, useRef, type Dispatch, type ReactNode } from 'react';
import type { LoggedEvent } from '../../core/model';
import { api } from './api';
import { hashForThread, threadIdFromHash } from './route';
import { initialState, reducer, type Action, type BoardState } from './state';

const RETRY_MS = 1500;

interface BoardContextValue {
  state: BoardState;
  dispatch: Dispatch<Action>;
}

const BoardContext = createContext<BoardContextValue | null>(null);

export function useBoard(): BoardContextValue {
  const value = useContext(BoardContext);
  if (!value) throw new Error('useBoard must be used inside BoardProvider');
  return value;
}

export function BoardProvider({ children }: { children: ReactNode }) {
  // A reload keeps the open Thread because the hash names it.
  const [state, dispatch] = useReducer(reducer, initialState, (initial) => ({
    ...initial,
    openThreadId: threadIdFromHash(location.hash),
  }));
  const lastSeq = useRef(state.lastSeq);
  lastSeq.current = state.lastSeq;

  // Following the hash is how a notification click, or a pasted link, opens a Thread.
  useEffect(() => {
    const follow = () => {
      const threadId = threadIdFromHash(location.hash);
      if (threadId) dispatch({ type: 'open-thread', threadId });
    };
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);

  // The other direction: opening or closing a Thread in the UI updates the hash.
  useEffect(() => {
    if (state.openThreadId) {
      const hash = hashForThread(state.openThreadId);
      if (location.hash !== hash) location.hash = hash;
    } else if (location.hash !== '') {
      history.replaceState(null, '', location.pathname + location.search);
    }
  }, [state.openThreadId]);

  useEffect(() => {
    let stopped = false;
    let socket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const retryLater = (action: () => void) => {
      dispatch({ type: 'connection', connection: 'down' });
      retryTimer = setTimeout(action, RETRY_MS);
    };

    // Reconnects ask for everything after the last event seen, so nothing is missed or reloaded.
    const connect = () => {
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${scheme}://${location.host}/api/events/ws?since=${lastSeq.current}`);
      socket = ws;
      ws.onopen = () => dispatch({ type: 'connection', connection: 'open' });
      ws.onmessage = (message) => {
        dispatch({ type: 'logged', logged: JSON.parse(String(message.data)) as LoggedEvent });
      };
      ws.onclose = () => {
        if (!stopped) retryLater(connect);
      };
    };

    const start = async () => {
      try {
        const snapshot = await api.getState();
        if (stopped) return;
        dispatch({ type: 'snapshot', snapshot });
        lastSeq.current = snapshot.seq;
        connect();
      } catch {
        if (!stopped) retryLater(() => void start());
      }
    };
    void start();

    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      socket?.close();
    };
  }, []);

  return <BoardContext value={{ state, dispatch }}>{children}</BoardContext>;
}

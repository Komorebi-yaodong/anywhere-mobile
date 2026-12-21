import {useCallback, useLayoutEffect, useRef, useState} from 'react';
import type {RemoteMessage} from '../remote/api';

export type PendingChatChoice = {
  conversationId: string;
  requestId?: string;
  questions: Array<{question: string; header: string; options: Array<{label: string; description: string}>}>;
};

export type ConversationTail = {
  loading: boolean;
  streamingId?: string;
  preview: string;
  localSends: Array<{id: number; text: string; state: 'waiting' | 'sending' | 'checking' | 'failed' | 'unknown'}>;
  queuedSends: Array<{requestId: string; text: string; position: number}>;
  detachedChoices: Array<[string, PendingChatChoice]>;
};

type Reading = {
  throughOrder: number;
  tail: ConversationTail;
};

type ReadingRows = {
  shown: RemoteMessage[];
  held: ReadonlyMap<string, RemoteMessage>;
};

function listEqual<T>(left: T[], right: T[], equal: (a: T, b: T) => boolean) {
  return left.length === right.length && left.every((item, index) => equal(item, right[index]));
}

/**
 * Hold presentation only. The workspace still streams, persists and sends from
 * the live data. While browsing, history edits/deletion/prepends still land;
 * only new rows at the newest edge and mutations of live assistant rows wait.
 */
export function useConversationReadingTail(rows: RemoteMessage[], tail: ConversationTail, activeAssistantId: string) {
  const [reading, setReading] = useState<Reading | null>(null);
  const committed = useRef<ReadingRows>({shown: rows, held: new Map()});
  const onPinnedChange = useCallback((pinned: boolean) => {
    setReading(previous => pinned ? null : previous || {
      throughOrder: rows[rows.length - 1]?.order ?? -Infinity,
      tail,
    });
  }, [rows, tail]);

  let shown = rows;
  let held = committed.current.held;
  let hasDeferredRows = false;
  if (reading) {
    if (activeAssistantId && !held.has(activeAssistantId)) {
      const row = committed.current.shown.find(item => item.uiMessageId === activeAssistantId);
      if (row) held = new Map(held).set(activeAssistantId, row);
    }
    shown = rows.flatMap(row => {
      if (row.order > reading.throughOrder) {
        hasDeferredRows = true;
        return [];
      }
      const stable = held.get(row.uiMessageId) || row;
      if (stable !== row) hasDeferredRows = true;
      return [stable];
    });
    if (listEqual(shown, committed.current.shown, (a, b) => a === b)) shown = committed.current.shown;
  }
  useLayoutEffect(() => {
    // Only committed rows may become a frozen row; never read an abandoned render.
    committed.current = {shown, held: reading ? held : new Map()};
  }, [shown, held, reading]);

  const shownTail = reading?.tail || tail;
  const hasDeferredTail = Boolean(reading && (shownTail.loading !== tail.loading || shownTail.preview !== tail.preview ||
    !listEqual(shownTail.localSends, tail.localSends, (a, b) => a.id === b.id && a.state === b.state && a.text === b.text) ||
    !listEqual(shownTail.queuedSends, tail.queuedSends, (a, b) => a.requestId === b.requestId && a.position === b.position && a.text === b.text) ||
    !listEqual(shownTail.detachedChoices, tail.detachedChoices, (a, b) => a[0] === b[0] && a[1] === b[1])));
  const dismissVisibleSend = (id: number | string) => {
    setReading(previous => previous && {...previous, tail: {
      ...previous.tail,
      localSends: previous.tail.localSends.filter(item => item.id !== id),
      queuedSends: previous.tail.queuedSends.filter(item => item.requestId !== id),
    }});
  };
  return {rows: shown, tail: shownTail, pinned: !reading, onPinnedChange, dismissVisibleSend,
    hasDeferredReplies: hasDeferredRows, hasDeferred: hasDeferredRows || hasDeferredTail};
}

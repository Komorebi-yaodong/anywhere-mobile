import type {RemoteMessage} from '../remote/api';

/**
 * Desktop uiMessageId is the only row identity. Do not infer duplicates from
 * canonical messageId, text, request IDs, reasoning, or tool-call membership.
 * Keep the server page's exact order/cardinality and reuse unchanged objects
 * so memoized native cards retain state without re-rendering on every poll.
 */
export function reconcileDesktopMessages(previous: RemoteMessage[], incoming: RemoteMessage[]): RemoteMessage[] {
  const byId = new Map(previous.map(message => [message.uiMessageId, message]));
  const next = incoming.map(message => {
    const existing = byId.get(message.uiMessageId);
    return existing && JSON.stringify(existing) === JSON.stringify(message) ? existing : message;
  });
  return next.length === previous.length && next.every((message, index) => message === previous[index]) ? previous : next;
}

export type TimelineRow = {
  uiMessageId: string;
  kind: 'work' | 'message';
  entries: RemoteMessage[];
  active?: boolean;
  replyActive?: boolean;
  reasoningBridge?: RemoteMessage;
  reply?: RemoteMessage;
};

export function isToolAttachment(message: RemoteMessage): boolean {
  return message.role === 'user' && (message.payload.origin === 'view_image' || message.payload.origin === 'view_pdf');
}

export function isCompaction(message: RemoteMessage): boolean {
  return message.role === 'compaction' || Boolean(message.payload.compaction);
}

export function isRealUser(message: RemoteMessage): boolean {
  return message.role === 'user' && !isToolAttachment(message) && !isCompaction(message);
}

function eligibleFinal(message: RemoteMessage, hasText: (m: RemoteMessage) => boolean) {
  const stage = message.payload.answerStage;
  return message.role === 'assistant' && !isCompaction(message) && !message.payload.toolCalls?.length &&
    stage !== 'process' && hasText(message) &&
    !/abort|interrupt|cancel|stop|fail|error/i.test(message.payload.status || '');
}

export function projectTimeline(messages: RemoteMessage[], hasText: (m: RemoteMessage) => boolean, streamingId: string, busy: boolean): TimelineRow[] {
  const rows: TimelineRow[] = [];
  let segment: RemoteMessage[] = [];
  const flush = (atTail: boolean) => {
    if (!segment.length) return;
    const last = segment[segment.length - 1];
    // A model segment can end before its tools do. Only the newest unclosed
    // work segment may use tool lifecycle as a fallback for a missing stream ID.
    const active = atTail && busy && !/abort|interrupt|cancel|stop|fail|error/i.test(last.payload.status || '') && (
      (streamingId && segment.some(item => item.uiMessageId === streamingId)) ||
      last.payload.toolCalls?.some(tool => ['waiting', 'choosing', 'executing'].includes(tool.status)) ||
      (!streamingId && /thinking|streaming|waiting-output|tool_call/.test(last.payload.status || '') &&
        !last.payload.endTime && !last.payload.completedTimestamp)
    );
    const activeStreamingBody = active && last.role === 'assistant' && !isCompaction(last) && hasText(last) &&
      !last.payload.toolCalls?.length && !/abort|interrupt|cancel|stop|fail|error/i.test(last.payload.status || '') &&
      !['preparing', 'requesting', 'compacting', 'retrying'].includes(last.payload.status || '');
    const final = activeStreamingBody ? last : (!active && eligibleFinal(last, hasText) &&
      (last.payload.answerStage === 'final' || !last.payload.answerStage) ? last : undefined);
    const entries = final ? segment.slice(0, -1) : segment;
    const reasoningBridge = final?.payload.reasoningContent ? final : undefined;
    if (entries.length || reasoningBridge) rows.push({uiMessageId: entries[0]?.uiMessageId || `work-reasoning:${final?.uiMessageId}`, kind: 'work', entries, reasoningBridge,
      active});
    if (final) rows.push({uiMessageId: final.uiMessageId, kind: 'message', entries: [final], ...(activeStreamingBody ? {active: true} : {})});
    segment = [];
  };
  for (const message of messages) {
    if (isRealUser(message) || (message.role !== 'assistant' && message.role !== 'tool' && !isToolAttachment(message) && !isCompaction(message))) {
      flush(false);
      rows.push({uiMessageId: message.uiMessageId, kind: 'message', entries: [message]});
    } else {
      segment.push(message);
      if (message.payload.answerStage === 'final' && eligibleFinal(message, hasText) && !(busy && streamingId === message.uiMessageId)) flush(false);
    }
  }
  flush(true);
  return rows;
}

// A single measured bubble owns both parts, but entries still refer to the
// original rows in order. The reply is not a child of the disclosure.
export function buildTurnRows(rows: TimelineRow[]): TimelineRow[] {
  const turns: TimelineRow[] = [];
  for (const row of rows) {
    const previous = turns[turns.length - 1];
    const reply = row.entries[0];
    if (previous?.kind === 'work' && !previous.reply && row.kind === 'message' && reply.role === 'assistant') {
      turns[turns.length - 1] = {...previous, reply, entries: [...previous.entries, reply], ...(row.active ? {replyActive: true} : {})};
    } else {
      turns.push(row);
    }
  }
  return turns;
}

export function workElapsed(entries: RemoteMessage[], active: boolean, now: number, reply?: RemoteMessage): string {
  const start = entries[0]?.payload.startTime;
  const tail = [...entries].reverse().find(entry => !isToolAttachment(entry) && !isCompaction(entry))?.payload;
  const finalStart = reply?.payload.reasoningContent
    ? reply.payload.responseStartedAt ?? reply.payload.endTime : reply?.payload.startTime;
  const end = active ? now : finalStart ?? tail?.endTime;
  if (!start || !end || !Number.isFinite(start) || !Number.isFinite(end) || end < start) return '';
  const secs = Math.floor((end - start) / 1000);
  const parts = [secs >= 3600 ? `${Math.floor(secs / 3600)} 小时` : '', secs >= 60 ? `${Math.floor(secs / 60) % 60} 分` : '', `${secs % 60} 秒`];
  return parts.filter(Boolean).join(' ');
}

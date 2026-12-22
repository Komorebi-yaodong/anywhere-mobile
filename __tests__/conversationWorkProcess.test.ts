import {isRealUser, projectTimeline, workElapsed} from '../src/components/conversationTimeline';
import type {RemoteMessage, RemoteMessagePayload} from '../src/remote/api';

const item = (id: string, role: string, patch: Partial<RemoteMessagePayload> = {}): RemoteMessage => ({
  messageId: 'canonical-' + id, uiMessageId: id, role, order: 1, payload: {
    content: '', reasoningContent: '', summary: '', summaryPrefix: '', timestamp: '', completedTimestamp: '',
    aiName: '', voiceName: '', status: '', toolCalls: [], ...patch,
  },
});
const hasText = (row: RemoteMessage) => Boolean(row.payload.content);
const call = {id: 'tool-x', name: 'view_image', status: 'completed'};

test('explicit final remains outside work; tool attachment and compaction do not create user boundaries', () => {
  const original = [
    item('user', 'user', {content: 'hi'}),
    item('tools', 'assistant', {content: 'checking', toolCalls: [call], answerStage: 'process'}),
    item('image', 'user', {origin: 'view_image', sourceToolCallId: call.id}),
    item('compact', 'compaction', {summary: 'rolled up'}),
    item('final', 'assistant', {content: 'done', reasoningContent: 'provider-supplied', answerStage: 'final'}),
  ];
  const rows = projectTimeline(original, hasText, '', false);
  expect(rows.map(row => row.kind)).toEqual(['message', 'work', 'message']);
  expect(rows[1].entries).toEqual(original.slice(1, 4));
  expect(rows[1].reasoningBridge).toBe(original[4]);
  expect(rows[2].entries[0]).toBe(original[4]);
  expect(isRealUser(original[2])).toBe(false);
});

test('places original interruption between process segments without inventing a final', () => {
  const original = [
    item('old-final', 'assistant', {content: 'old', answerStage: 'final'}),
    item('user', 'user'),
    item('before', 'assistant', {content: 'unfinished', answerStage: 'process'}),
    item('interrupt', 'user'),
    item('after', 'assistant', {content: 'continuing', answerStage: 'process'}),
  ];
  const rows = projectTimeline(original, hasText, 'after', true);
  expect(rows.map(row => [row.kind, row.uiMessageId])).toEqual([
    ['message', 'old-final'], ['message', 'user'], ['work', 'before'], ['message', 'interrupt'], ['message', 'after'],
  ]);
  expect(rows[2].active).toBe(false);
  expect(rows[4].active).toBe(true);
});

test('in-progress assistant text stays in the body until a tool call arrives', () => {
  const assistant = item('stream', 'assistant', {content: 'streaming', answerStage: 'process'});
  expect(projectTimeline([assistant], hasText, 'stream', true)[0].kind).toBe('message');
  expect(projectTimeline([{...assistant, payload: {...assistant.payload, toolCalls: [call]}}], hasText, 'stream', true)[0].kind).toBe('work');
  expect(projectTimeline([{...assistant, payload: {...assistant.payload, answerStage: 'final'}}], hasText, '', false)[0].kind).toBe('message');
});

test('duration uses only actual execution timing metadata', () => {
  expect(workElapsed([item('a', 'assistant', {timestamp: '2026-12-01 13:00:00', completedTimestamp: '2026-12-01 13:00:10'})], false, 0)).toBe('');
  expect(workElapsed([item('a', 'assistant', {startTime: 1000, endTime: 62000})], false, 0)).toBe('1 分 1 秒');
});

import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {AppState} from 'react-native';
import {useConversationWorkspace} from '../src/hooks/useConversationWorkspace';
import {clearConversationPreviews, registerConversationPreviews, storeConversationPreview} from '../src/services/conversationPreviewCache';
import type {DesktopStatus, PairedDesktop} from '../src/domain/pairing';
import type {ConversationMessagesResult, RemoteRequest, RemoteTrackedRequest} from '../src/remote/api';

const id = 'synthetic-reconnect-chat';
const desktopId = 'synthetic-reconnect-desktop';
const page = (content: string) => ({ok: true, conversation: {conversationId: id, title: 'Synthetic', revision: 1, project: null},
  messages: [{messageId: 'message-1', uiMessageId: 'row-1', role: 'user', order: 1, payload: {content, timestamp: '2026-01-01', toolCalls: []}}],
  page: {pageSize: 50, hasMore: false, nextBeforeUiOrder: null}} as unknown as ConversationMessagesResult);
function deferred<T>() {let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => {resolve = yes; reject = no;}); return {promise, resolve, reject};}
function fixture() {
  let workspace!: ReturnType<typeof useConversationWorkspace>;
  const first = deferred<unknown>();
  const history = deferred<ConversationMessagesResult>();
  let canWrite = false;
  let dispatched = 0;
  const request = jest.fn(async (_id: string, method: string) => {
    if (method === 'conversation.messages.list') return history.promise;
    if (method === 'conversation.opened.list') return {sessions: [{conversationId: id, controlledByThisDevice: canWrite, mobileControlled: canWrite}]};
    if (method === 'conversation.open') return {mobileControlled: canWrite};
    if (method === 'conversation.request.get') return {requestId: 'original-1', conversationId: id, terminal: true, event: 'assistant.completed', eventSequence: 2};
    return {};
  }) as unknown as RemoteRequest;
  const tracked = jest.fn((_id: string, _method: string, _params: Record<string, unknown>) => {
    dispatched++;
    return {requestId: `original-${dispatched}`, response: dispatched === 1 ? first.promise : Promise.resolve({accepted: true})};
  });
  const subscribeEvents = () => () => undefined;
  function Harness({status, generation}: {status: DesktopStatus; generation: number}) {
    workspace = useConversationWorkspace({desktopId, desktopStatus: status, connectionGeneration: generation, request, requestTracked: tracked as unknown as RemoteTrackedRequest, subscribeEvents});
    return null;
  }
  return {Harness, request, tracked, first, history, allow: () => {canWrite = true;}, get state() {return workspace;}};
}

beforeEach(() => {jest.spyOn(AppState, 'addEventListener').mockImplementation(() => ({remove: jest.fn()}));});
afterEach(async () => {await clearConversationPreviews(desktopId); jest.restoreAllMocks();});

it('renders a cached preview without network and replaces it when Desktop catches up', async () => {
  const f = fixture();
  await registerConversationPreviews({id: desktopId, desktopIdentityPublicKey: 'test-pub', pairedAt: 'test-pair'} as PairedDesktop, f.request);
  await storeConversationPreview(f.request, desktopId, page('previously synced'));
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<f.Harness status="连接中" generation={1} />);});
    await act(async () => f.state.selectConversation(id));
    expect(f.state.messages[0].payload.content).toBe('previously synced');
    expect(f.state.showingPreview).toBe(true);
    expect(f.state.canControlConversation(id)).toBe(false);
    expect(f.request).not.toHaveBeenCalled();
    await act(async () => root.update(<f.Harness status="在线" generation={2} />));
    expect(f.state.messages[0].payload.content).toBe('previously synced');
    await act(async () => f.history.resolve(page('new message from Desktop')));
    expect(f.state.messages.map(row => row.payload.content)).toEqual(['new message from Desktop']);
    expect(f.state.showingPreview).toBe(false);
  } finally {if (root) await act(async () => root.unmount());}
});

it('never writes as observer and never resends an uncertain submitted entry', async () => {
  const f = fixture();
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<f.Harness status="离线" generation={1} />);});
    await act(async () => {
      f.state.selectConversation(id);
      f.state.stageLocalSend('first');
      f.state.stageLocalSend('second');
    });
    expect(f.tracked).not.toHaveBeenCalled();
    await act(async () => {f.history.resolve(page('existing')); root.update(<f.Harness status="在线" generation={2} />);});
    expect(f.tracked).not.toHaveBeenCalled();
    expect(f.state.localSends).toHaveLength(2);
    await act(async () => {f.allow(); await f.state.refreshOpenedSessions();});
    expect(f.tracked.mock.calls.map(call => call[2].text)).toEqual(['first']);
    await act(async () => {
      root.update(<f.Harness status="连接中" generation={2} />);
      f.first.reject(Object.assign(new Error('closed'), {code: 'remote_transport_closed'}));
    });
    expect(f.state.localSends.map(item => item.state)).toEqual(['checking', 'waiting']);
    await act(async () => root.update(<f.Harness status="在线" generation={3} />));
    expect(f.request).toHaveBeenCalledWith(desktopId, 'conversation.request.get', {requestId: 'original-1'});
    expect(f.tracked.mock.calls.map(call => call[2].text)).toEqual(['first', 'second']);
  } finally {if (root) await act(async () => root.unmount());}
});

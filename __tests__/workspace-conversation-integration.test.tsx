import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {Alert, AppState, ScrollView, Text, TextInput, Vibration} from 'react-native';
import {WorkspaceShell} from '../src/components/WorkspaceShell';
import {ConversationMessageList} from '../src/components/ConversationMessageList';
import {ConversationMenu} from '../src/components/ConversationMenu';
import {createBusinessRouter} from '../src/remote/businessRouter';

import type {DesktopRuntime} from '../src/hooks/useDesktops';
import type {RemoteRequest, RemoteTrackedRequest, ConversationSummary} from '../src/remote/api';

// Real Shell + real workspace hook. Only unrelated native media is replaced.
jest.mock('../src/hooks/useAudioRecording', () => ({useAudioRecording: () => ({recording: false, processing: false, cancel: jest.fn()})}));
jest.mock('../src/hooks/useAttachmentQueue', () => ({useAttachmentQueue: () => ({uploads: [], busy: false, markSubmitted: jest.fn()})}));
jest.mock('../src/services/remoteImageCache', () => ({cacheRemoteImage: jest.fn(async () => '')}));
const A = 'conversation-integration-old-001', C = 'conversation-integration-new-001';
function deferred() {let resolve!: (value: unknown) => void; const promise = new Promise<unknown>(yes => {resolve = yes;}); return {promise, resolve};}
function button(root: TestRenderer.ReactTestRenderer, label: string) {
  const text = root.root.findAllByType(Text).find(node => node.props.children === label);
  let node = text?.parent;
  while (node && typeof node.props.onPress !== 'function') node = node.parent;
  if (!node) throw new Error(`Missing button: ${label}`);
  return node;
}
function fixture(opened: boolean, {busy = false, initiallyMobile = true}: {busy?: boolean; initiallyMobile?: boolean} = {}) {
  const admitted = deferred(), completed = deferred();
  let created = false, moved = false, mobileControlled = initiallyMobile;
  let pendingQueries = 0;
  const queryRouter = createBusinessRouter(async method => {
    if (method === 'remote.contract.negotiate') return {selected: {major: 1, minor: 1}, capabilities: ['command.durable.v1'], serverEpoch: 'integration', limits: {eventRetention: 512, operationRetentionMs: 1800000}};
    if (method !== 'operation.status.get') throw new Error('Unexpected query');
    const base = {operationId: 'create-integration-command', code: null, acceptedAt: 100, expiresAt: 10000, receipt: null};
    if (pendingQueries++ === 0) return {...base, conversationId: null, state: 'running', terminal: false,
      progress: {requestId: base.operationId, conversationId: null, terminal: false, event: 'conversation.command.pending', eventSequence: 0}};
    const final = await completed.promise as {result: Record<string, unknown>};
    return {...base, conversationId: C, state: 'succeeded', terminal: true,
      progress: {requestId: base.operationId, conversationId: C, terminal: true, event: 'conversation.operation.completed', result: final.result}};
  });
  queryRouter.welcome(['remote.contract.negotiate']);

  const summary = (id: string) => ({conversationId: id, title: id === A ? 'Old chat' : 'New chat', readable: true, project: moved && id === A ? {projectId: 'target-project', name: 'Target'} : null});
  const session = {conversationId: A, title: 'Old chat', windowId: 'window-integration-old', hidden: true, controlledByThisDevice: true, mobileControlled: true, busy};
  const rpc = jest.fn(async (_id: string, method: string, params?: Record<string, unknown>): Promise<unknown> => {
    if (method === 'workspace.bootstrap.get') return {ok: true, configured: true, profile: {displayName: 'Synthetic'}, projects: [{projectId: 'target-project', name: 'Target'}], assistants: []};
    if (method === 'conversation.assistants.list') return {assistants: [{code: 'Code', name: 'Create Synthetic', icon: ''}]};
    if (method === 'workspace.assistants.list') return {assistants: []};
    if (method === 'conversation.list') return {configured: true, conversations: created ? [summary(C), summary(A)] : [summary(A)], page: {hasMore: false, nextCursor: null, limit: 100}};
    if (method === 'conversation.opened.list') return {sessions: opened ? [{...session, controlledByThisDevice: mobileControlled, mobileControlled}] : []};
    if (method === 'conversation.messages.list') return {conversation: {conversationId: params?.conversationId}, messages: params?.conversationId === A ? [{uiMessageId: 'old-message', role: 'user', order: 1, payload: {content: 'OLD CONTENT MUST NOT BE NEW CHAT'}}] : [], page: {hasMore: false, nextBeforeUiOrder: null, pageSize: 50}};
    if (method === 'conversation.open') return {ok: true, conversationId: params?.conversationId, mobileControlled, observingDesktop: !mobileControlled};
    if (method === 'conversation.handoff') {mobileControlled = false; return {ok: true, conversationId: params?.conversationId, mobileControlled};}
    if (method === 'conversation.takeover') {mobileControlled = true; return {ok: true, conversationId: params?.conversationId, mobileControlled};}
    if (method === 'remote.status.get') return {capabilities: ['conversation.project.set', 'conversation.delete']};
    if (method === 'conversation.request.get') return params?.requestId === 'create-integration-command' ? queryRouter.route(method, params!, 20000, 'poll-create-fixture', Date.now()) : {terminal: true, event: 'conversation.operation.completed', result: {}};
    return {};
  });
  let sends = 0;
  const tracked = jest.fn((_id: string, method: string, _params?: Record<string, unknown>, _timeout?: number) => {
    if (method === 'conversation.create') return {requestId: 'create-integration-command', response: admitted.promise};
    if (method === 'conversation.send') return {requestId: `fixture-send-${++sends}`, response: Promise.resolve({accepted: true})};
    moved = true;
    return {requestId: 'move-integration-command', response: Promise.resolve({accepted: true})};
  });
  let events: ((id: string, event: any) => void) | undefined;
  const props = {desktop: {id: 'desktop-integration-fixture', name: 'Synthetic', status: '在线'} as DesktopRuntime, request: rpc as RemoteRequest, requestTracked: tracked as RemoteTrackedRequest,
    subscribeEvents: (listener: typeof events) => {events = listener; return () => {events = undefined;};}, onHome: jest.fn()};
  return {props, rpc, tracked, admitted, completed,
    emit(event: string, requestId: string, eventSequence: number, extra: Record<string, unknown> = {}) {
      events?.(props.desktop.id, {kind: 'event', event, payload: {requestId, conversationId: A, eventSequence, ...extra}});
    },
    complete() {created = true; completed.resolve({terminal: true, event: 'conversation.operation.completed', result: {conversationId: C, title: 'New chat', promptCode: 'Code'}});}, windowsChanged() {events?.(props.desktop.id, {kind: 'event', event: 'conversation.windows.changed', payload: {}});}};
}
beforeEach(() => {jest.spyOn(AppState, 'addEventListener').mockImplementation(() => ({remove: jest.fn()}));});
afterEach(() => jest.restoreAllMocks());

it.each([false, true])('never renders old chat on accepted create with opened=%s, then navigates only to real ID', async opened => {
  const f = fixture(opened);let root!: TestRenderer.ReactTestRenderer;
  const base = f.rpc.getMockImplementation()!;
  const openNew = deferred(), viewNew = deferred();
  const negotiated = negotiatedViews(base);
  f.rpc.mockImplementation((id, method, params) => {
    if (params?.conversationId === C && method === 'conversation.open') return openNew.promise;
    if (params?.conversationId === C && method === 'conversation.view.get') return viewNew.promise;
    return negotiated(id, method, params);
  });
  await act(async () => {root = TestRenderer.create(<WorkspaceShell {...f.props} />);});
  if (opened) await act(async () => {root.root.findAll(node => node.props.accessibilityRole === 'tab' && node.props.accessibilityLabel === '新的聊天' && typeof node.props.onPress === 'function')[0].props.onPress();});
  await act(async () => {button(root, 'Create Synthetic').props.onPress();});
  expect(root.root.findAllByType(ConversationMessageList)).toHaveLength(0);
  await act(async () => {f.admitted.resolve({accepted: true});});
  await act(async () => {f.windowsChanged();});
  expect(root.root.findAllByType(ConversationMessageList)).toHaveLength(0);
  await act(async () => {f.complete(); await new Promise<void>(resolve => setTimeout(resolve, 450));});
  const list = root.root.findByType(ConversationMessageList);
  expect(composer(root)?.props.editable).toBe(true);
  await act(async () => composer(root)?.props.onChangeText('draft before new history'));
  expect(action(root, '发送').props.disabled).toBe(true);
  expect(f.tracked.mock.calls.some(call => call[1] === 'conversation.send')).toBe(false);
  expect(list.props.messages).toEqual([]);
  expect(f.rpc.mock.calls.filter(call => call[1] === 'conversation.request.get')).toHaveLength(2);
  expect(JSON.stringify(root.toJSON())).not.toContain('Desktop 执行状态尚待确认');

  expect(f.rpc.mock.calls.some(call => call[1] === 'conversation.open' && call[2]?.conversationId === C)).toBe(true);
  expect(f.tracked.mock.calls.filter(call => call[1] === 'conversation.create')).toHaveLength(1);
  await act(async () => openNew.resolve({ok:true, conversationId:C, mobileControlled:true}));
  expect(composer(root)?.props.value).toBe('draft before new history');
  await act(async () => viewNew.resolve(syntheticView(C, 'this_device')));
  expect(composer(root)?.props.value).toBe('draft before new history');
  expect(action(root, '发送').props.disabled).toBe(false);
  await act(async () => root.unmount());
});

it('reloads catalog after moving an unopened long-pressed conversation, without opening it', async () => {
  const f = fixture(false);let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {root = TestRenderer.create(<WorkspaceShell {...f.props} />);});
  const drawer = root.root.findAll(node => typeof node.props.onConversationMenu === 'function')[0];
  const before = f.rpc.mock.calls.filter(call => call[1] === 'conversation.list').length;
  await act(async () => {drawer.props.onConversationMenu({conversationId: A, title: 'Old chat', readable: true} as ConversationSummary);});
  expect(root.root.findAllByType(ConversationMenu)).toHaveLength(1);
  const press = (label: string) => root.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0].props.onPress();
  await act(async () => {press('选择所属项目');});
  await act(async () => {press('项目 Target');});
  await act(async () => {press('保存到项目');});
  expect(f.rpc.mock.calls.filter(call => call[1] === 'conversation.list').length).toBeGreaterThan(before);
  expect(f.rpc.mock.calls.some(call => call[1] === 'conversation.open')).toBe(false);
  const updatedDrawer = root.root.findAll(node => typeof node.props.onConversationMenu === 'function')[0];
  expect(updatedDrawer.props.byProject.get('target-project')[0].conversationId).toBe(A);
  await act(async () => root.unmount());
});

function selectFixtureChat(root: TestRenderer.ReactTestRenderer) {
  const drawer = root.root.findAll(node => typeof node.props.onConversationMenu === 'function')[0];
  drawer.props.onSelectConversation(A);
}

it('keeps the composer usable while connecting and drains text once after fresh control', async () => {
  const f = fixture(true);
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...f.props} />);});
    await act(async () => selectFixtureChat(root));
    const offline = {...f.props.desktop, status: '连接中' as const, detail: '正在重连…'};
    await act(async () => root.update(<WorkspaceShell {...f.props} desktop={offline} />));
    const input = () => root.root.findAll(node => node.props.placeholder === '输入消息与 AI 聊天' && typeof node.props.onChangeText === 'function')[0];
    expect(input().props.editable).toBe(true);
    expect(JSON.stringify(root.toJSON())).not.toMatch(/正在重连|网络连接已断开/);
    await act(async () => input().props.onChangeText('synthetic offline message'));
    const send = root.root.findAll(node => node.props.accessibilityLabel === '发送' && typeof node.props.onPress === 'function')[0];
    await act(async () => send.props.onPress());
    expect(f.tracked).not.toHaveBeenCalled();
    expect(input().props.value).toBe('');
    expect(JSON.stringify(root.toJSON())).toContain('synthetic offline message');
    await act(async () => root.update(<WorkspaceShell {...f.props} desktop={{...offline, reconnectFailed: true}} />));
    expect(JSON.stringify(root.toJSON())).toContain('网络连接已断开');
    await act(async () => root.update(<WorkspaceShell {...f.props} desktop={{...f.props.desktop, connectionGeneration: 2}} />));
    expect(f.tracked.mock.calls.filter(call => call[1] === 'conversation.send')).toEqual([[f.props.desktop.id, 'conversation.send', {conversationId: A, text: 'synthetic offline message', uploadIds: []}, 30000]]);
    expect(JSON.stringify(root.toJSON())).not.toContain('网络连接已断开');
  } finally {if (root) await act(async () => root.unmount());}
});

it('shows navigator only on manual scrolling and confirms title-bar handoff before vibrating', async () => {
  jest.useFakeTimers();
  const f = fixture(true);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const vibrate = jest.spyOn(Vibration, 'vibrate').mockImplementation(() => undefined);
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...f.props} />);});
    await act(async () => selectFixtureChat(root));
    const byLabel = (label: string) => root.root.findAll(node => node.props.accessibilityLabel === label);
    const scroll = root.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === '聊天消息列表')!;
    const move = (y: number) => scroll.props.onScroll({nativeEvent: {contentOffset: {y}, contentSize: {height: 500}, layoutMeasurement: {height: 200}}});
    await act(async () => move(30));
    expect(byLabel('跳到顶部')).toHaveLength(0);
    await act(async () => {scroll.props.onScrollBeginDrag(); move(70); scroll.props.onScrollEndDrag();});
    expect(byLabel('跳到顶部').length).toBeGreaterThan(0);
    await act(async () => {jest.advanceTimersByTime(1601);});
    expect(byLabel('跳到顶部')).toHaveLength(0);
    const control = byLabel('手机控制中，交还 Desktop').find(node => typeof node.props.onPress === 'function')!;
    await act(async () => control.props.onPress());
    expect(alert.mock.lastCall?.[0]).toBe('交还给桌面端？');
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(f.rpc.mock.calls.some(call => call[1] === 'conversation.handoff')).toBe(false);
    await act(async () => alert.mock.lastCall?.[2]?.find(item => item.text === '确定')?.onPress?.());
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(f.rpc.mock.calls.some(call => call[1] === 'conversation.handoff')).toBe(true);
    const take = byLabel('Desktop 控制中，接管会话').find(node => typeof node.props.onPress === 'function')!;
    await act(async () => take.props.onPress());
    expect(alert.mock.lastCall?.[0]).toBe('接管会话？');
    expect(vibrate).toHaveBeenCalledTimes(2);
  } finally {if (root) await act(async () => root.unmount()); jest.useRealTimers();}
});

const B = 'conversation-integration-switch-002';
const frozenView = require('../packages/remote-contract/fixtures/v1.0-view.json');
function syntheticView(id: string, owner: 'desktop' | 'this_device' | 'other_device' | 'none' | 'unknown') {
  return {...frozenView, page: {...frozenView.page, conversation: {...frozenView.page.conversation, conversationId: id}, messages: []},
    runtime: {...frozenView.runtime, conversationId: id, control: {owner, canWrite: owner === 'this_device', epoch: `test-${owner}`}}};
}
function negotiatedViews(base: (id: string, method: string, params?: Record<string, unknown>) => Promise<unknown>) {
  return (id: string, method: string, params?: Record<string, unknown>) => {
    if (method === 'remote.status.get') return Promise.resolve({capabilities: ['remote.contract.negotiate']});
    if (method === 'remote.contract.negotiate') return Promise.resolve({selected: {major: 1, minor: 0},
      capabilities: ['conversation.view.v1','conversation.runtime.v1','conversation.invalidation.v1'], serverEpoch: frozenView.serverEpoch,
      limits: {eventRetention: 512, operationRetentionMs: 1800000}});
    if (method === 'conversation.view.get') return Promise.resolve(syntheticView(String(params?.conversationId), 'desktop'));
    return base(id, method, params);
  };
}
function composer(root: TestRenderer.ReactTestRenderer) {
  return root.root.findAllByType(TextInput).find(node => node.props.placeholder === '输入消息与 AI 聊天');
}
function action(root: TestRenderer.ReactTestRenderer, label: string) {
  const node = root.root.findAll(item => item.props.accessibilityLabel === label && typeof item.props.onPress === 'function')[0];
  if (!node) throw new Error(`Missing action: ${label}`);
  return node;
}

it.each(['desktop','none'] as const)('can draft immediately while a saved session opens, even if history first reports %s', async intermediate => {
  const f = fixture(false);
  const open = deferred(), currentView = deferred();
  const negotiated = negotiatedViews(f.rpc.getMockImplementation()!);
  let opening = false, confirmed = false;
  f.rpc.mockImplementation((id, method, params) => {
    if (method === 'conversation.open') {opening = true; return open.promise;}
    if (method === 'conversation.view.get') return confirmed ? currentView.promise : Promise.resolve(syntheticView(A, opening ? intermediate : 'none'));
    return negotiated(id, method, params);
  });
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...f.props} />);});
    await act(async () => selectFixtureChat(root));
    expect(composer(root)?.props.editable).toBe(true);
    await act(async () => f.windowsChanged());
    expect(composer(root)?.props.editable).toBe(true);
    await act(async () => composer(root)?.props.onChangeText('saved draft during open'));
    expect(action(root, '发送').props.disabled).toBe(true);
    await act(async () => action(root, '发送').props.onPress());
    expect(f.tracked.mock.calls.some(call => call[1] === 'conversation.send')).toBe(false);
    await act(async () => {confirmed = true; open.resolve({ok:true, conversationId:A, mobileControlled:true});});
    expect(composer(root)?.props.value).toBe('saved draft during open');
    await act(async () => currentView.resolve(syntheticView(A, 'this_device')));
    expect(composer(root)?.props.value).toBe('saved draft during open');
    expect(action(root, '发送').props.disabled).toBe(false);
  } finally {if (root) await act(async () => root.unmount());}
});

it('keeps a confirmed observer hidden across navigation with missing and late control snapshots', async () => {
  const f = fixture(false, {initiallyMobile:false});
  const negotiated = negotiatedViews(f.rpc.getMockImplementation()!);
  const nextOpen = deferred(), nextView = deferred();
  let reentering = false;
  f.rpc.mockImplementation((id, method, params) => {
    if (reentering && method === 'conversation.open' && params?.conversationId === A) return nextOpen.promise;
    if (reentering && method === 'conversation.view.get' && params?.conversationId === A) return nextView.promise;
    return negotiated(id, method, params);
  });
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...f.props} />);});
    await act(async () => selectFixtureChat(root));
    expect(composer(root)).toBeUndefined();
    const pick = (id: string) => root.root.findAll(node => typeof node.props.onConversationMenu === 'function')[0].props.onSelectConversation(id);
    await act(async () => pick(B));
    await act(async () => {reentering = true; pick(A);});
    expect(composer(root)).toBeUndefined();
    await act(async () => nextView.resolve(syntheticView(A, 'unknown')));
    expect(composer(root)).toBeUndefined();
    await act(async () => nextOpen.resolve({ok:true, conversationId:A, mobileControlled:false, observingDesktop:true}));
    expect(composer(root)).toBeUndefined();
    expect(f.rpc.mock.calls.some(call => call[1] === 'conversation.takeover')).toBe(false);
  } finally {if (root) await act(async () => root.unmount());}
});

it('lets a busy Desktop session be taken over and handed back from the list without cancelling it', async () => {
  const f = fixture(true, {busy:true, initiallyMobile:false});
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...f.props} />);});
    expect(action(root, '接管').props.disabled).not.toBe(true);
    await act(async () => action(root, '接管').props.onPress());
    expect(action(root, '关闭会话').props.disabled).toBe(true);
    expect(action(root, '交还 Desktop').props.disabled).not.toBe(true);
    await act(async () => action(root, '交还 Desktop').props.onPress());
    expect(action(root, '接管').props.disabled).not.toBe(true);
    expect(f.rpc.mock.calls.filter(call => ['conversation.takeover','conversation.handoff'].includes(call[1])).map(call => call[1]))
      .toEqual(['conversation.takeover','conversation.handoff']);
    expect([...f.rpc.mock.calls, ...f.tracked.mock.calls].some(call => ['conversation.cancel','conversation.send','conversation.close'].includes(call[1]))).toBe(false);
  } finally {if (root) await act(async () => root.unmount());}
});

it.each(['标记', '底部按钮', '手势', '切换会话'] as const)('protects an older reading position while a stream grows, stops and a queued request starts (%s)', async returnPath => {
  const f = fixture(true);
  const base = f.rpc.getMockImplementation()!;
  const row = (order: number, role: string, content: string) => ({
    messageId: `stored-${order}`, uiMessageId: `row-${order}`, order, role,
    payload: {content, toolCalls: [], timestamp: '', completedTimestamp: ''},
  });
  const original = Array.from({length: 11}, (_, index) => row(index + 1, 'user', `history-${index + 1}`));
  let aRows = [...original, row(12, 'assistant', 'partial A')];
  f.rpc.mockImplementation((id, method, params) => method === 'conversation.messages.list'
    ? Promise.resolve({conversation: {conversationId: params?.conversationId},
        messages: params?.conversationId === A ? aRows : [row(1, 'assistant', 'other conversation')],
        page: {hasMore:false, nextBeforeUiOrder:null, pageSize:50}})
    : base(id, method, params));
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...f.props} />);});
    await act(async () => selectFixtureChat(root));
    const list = () => root.root.findByType(ConversationMessageList);
    const scroll = () => root.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === '聊天消息列表')!;
    const input = () => composer(root)!;
    const text = (value: string) => root.root.findAllByType(Text).some(node => node.props.children === value);
    const motion = (y: number, height = 500) => ({nativeEvent: {contentOffset: {y}, contentSize: {height: 1200}, layoutMeasurement: {height}}});
    await act(async () => input().props.onChangeText('begin first turn'));
    await act(async () => action(root, '发送').props.onPress());
    await act(async () => f.emit('assistant.delta', 'fixture-send-1', 1, {uiMessageId: 'row-12', textDelta: ' live', textOffset: 9}));
    const visibleMessages = () => list().props.messages.flatMap((entry: {entries: any[]}) => entry.entries);
    const fullReply = () => visibleMessages().find((message: {uiMessageId: string}) => message.uiMessageId === 'row-12')?.payload.content;
    expect(fullReply()).toBe('partial A live'); // Still live at the newest edge.
    await act(async () => {
      scroll().props.onLayout({nativeEvent:{layout:{height:500}}});
      scroll().props.onContentSizeChange(390, 1200);
      scroll().props.onScrollBeginDrag();
      scroll().props.onScroll(motion(500));
      scroll().props.onScrollEndDrag();
    });
    const frozenRows = list().props.messages;
    const oldLoader = Boolean(list().props.footer);
    await act(async () => f.emit('assistant.delta', 'fixture-send-1', 2, {uiMessageId: 'row-12', textDelta: ' grows', textOffset: 14}));
    expect(fullReply()).toBe('partial A live');
    expect(list().props.messages).toBe(frozenRows);
    expect(text('有新回复')).toBe(true);
    expect(scroll().findAllByType(Text).some(node => node.props.children === '有新回复')).toBe(false);
    await act(async () => input().props.onChangeText('continue while reading'));
    await act(async () => action(root, '排队').props.onPress());
    expect(f.tracked.mock.calls.filter(call => call[1] === 'conversation.send')).toHaveLength(2);
    expect(JSON.stringify(root.toJSON())).not.toContain('等待发送 1');
    expect(action(root, '停止')).toBeTruthy(); // The actual operation was never paused.
    await act(async () => f.emit('assistant.completed', 'fixture-send-1', 3));
    expect(Boolean(list().props.footer)).toBe(oldLoader); // Footer removal cannot shrink the transcript.
    aRows = [...original, row(12, 'assistant', 'A finished'), row(13, 'user', 'continue while reading'), row(14, 'assistant', 'fresh reply B')];
    await act(async () => f.emit('assistant.started', 'fixture-send-2', 1, {userUiMessageId: 'row-13'}));
    expect(list().props.messages).toBe(frozenRows);
    expect(fullReply()).toBe('partial A live');

    // Unexpected native layout/scroll reports from IME resize are not user return intent.
    await act(async () => {
      scroll().props.onLayout({nativeEvent:{layout:{height:320}}});
      scroll().props.onScroll(motion(0, 320));
    });
    expect(list().props.messages).toBe(frozenRows);
    expect(text('有新回复')).toBe(true);

    if (returnPath === '切换会话') {
      await act(async () => root.root.findAll(node => typeof node.props.onConversationMenu === 'function')[0].props.onSelectConversation(B));
      expect(visibleMessages().map((message: any) => message.payload.content)).toEqual(['other conversation']);
      await act(async () => f.emit('assistant.delta', 'fixture-send-2', 2, {uiMessageId: 'row-14', textDelta: ' late old room'}));
      expect(visibleMessages().map((message: any) => message.payload.content)).toEqual(['other conversation']);
    } else {
      if (returnPath === '标记') await act(async () => button(root, '有新回复').props.onPress());
      if (returnPath === '底部按钮') await act(async () => action(root, '跳到底部').props.onPress());
      if (returnPath === '手势') {
        await act(async () => {
          scroll().props.onScrollBeginDrag();
          scroll().props.onScroll(motion(37, 320));
        });
        expect(list().props.messages).toBe(frozenRows); // The 48pt exit threshold isn't a return.
        await act(async () => scroll().props.onScrollEndDrag(motion(0, 320)));
      }
      expect(visibleMessages().at(-1)?.payload.content).toBe('fresh reply B');
      await act(async () => f.emit('assistant.delta', 'fixture-send-2', 2, {uiMessageId: 'row-14', textDelta: ' now live', textOffset: 13}));
      expect(visibleMessages().at(-1)?.payload.content).toBe('fresh reply B now live');
    }
    expect(text('有新回复')).toBe(false);
  } finally {if (root) await act(async () => root.unmount());}
});

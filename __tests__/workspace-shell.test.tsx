import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import {Alert, Image, ScrollView, Text, TextInput, StyleSheet, Vibration, View} from 'react-native';
import {
  filterSessionMcpServers,
  filterSessionSkills,
  keyboardFrameNeedsComposerScroll,
  isPinnedToBottom,
  adjacentMessageIndex,
  hasMessageBubble,
  shouldRenderMessage,
  WorkspaceShell,
} from '../src/components/WorkspaceShell';
import type { DesktopRuntime } from '../src/hooks/useDesktops';
import type { RemoteRequest, RemoteTrackedRequest } from '../src/remote/api';

import {ActivityIndicator as ThemedActivityIndicator} from '../src/components/ThemedNative';

import {ManagementSettings} from '../src/components/ManagementSettings';

import {ConversationMessageList} from '../src/components/ConversationMessageList';

import {ConversationLoading} from '../src/components/ConversationLoading';

import {directoryMessage} from '../test-fixtures/directoryTree';

import {ThemeProvider, palettes, themePreferenceStore} from '../src/components/theme';
import {AppearanceSettings} from '../src/components/AppearanceSettings';

import {ChatStartSwipe} from '../src/components/ChatStartSwipe';
import {usageFixture} from '../test-fixtures/usage';


const mockCreate = jest.fn(async (_code: string, _onCreated?: (id: string) => void) => undefined);
const mockCancel = jest.fn(async () => undefined);
const mockSend = jest.fn(async () => undefined);

const mockReaskLastAssistant = jest.fn(async () => undefined);
const mockResendLastUser = jest.fn(async () => undefined);
const mockSelectConversation = jest.fn();
const mockTakeoverConversation = jest.fn(async () => undefined);
const mockHandoffConversation = jest.fn(async () => undefined);
const mockCloseConversation = jest.fn(async () => undefined);
const mockRefreshOpenedSessions = jest.fn(async () => undefined);
let mockOpenedSessions: Array<Record<string, unknown>> = [];
let mockOpenedSessionsReady = true;
let mockCatalog: Array<Record<string, any>> = [];
let mockWorkspaceMessages: Array<Record<string, any>> = [];
let mockConversationModel = '';
let mockConversationAssistant = {code: '', name: '', avatarUrl: ''};
let mockActiveTurn: any = null;
let mockPendingChoices: Record<string, unknown> = {};
const mockSubmitChoice = jest.fn(async () => undefined);
let mockControlOwner: string | undefined;
let mockCanWrite: boolean | undefined;
let mockOnCapture: ((capture: unknown) => Promise<unknown>) | undefined;
jest.mock('../src/services/avatarResourceCache', () => ({
  ensureAvatarResource: jest.fn(async ({resource}: {resource?: {code?: string; version?: string}}) => resource ? ({
    uri: `file:///cache/${resource.code || 'profile'}-${resource.version || 'fixture'}.png`,
    version: resource.version || 'fixture',
    expiresAt: '2099-01-01T00:00:00.000Z',
  }) : undefined),
  isAvatarCacheValid: jest.fn(() => false),
  removeAvatarCache: jest.fn(async () => undefined),
}));
jest.mock('../src/services/remoteImageCache', () => ({
  cacheRemoteImage: jest.fn(async () => ''),
  cacheRemoteHttpsResource: jest.fn(async () => ({uri: 'file:///cache/profile-https.png', version: 'fixture', expiresAt: '2099-01-01T00:00:00.000Z', mimeType: 'image/png', byteLength: 1})),
}));
jest.mock('../src/services/mediaAttachment', () => ({
  uploadAudioCapture: jest.fn(async () => ({
    uploadId: 'upload-audio-fixture',
  })),
}));
jest.mock('../src/hooks/useConversationWorkspace', () => ({
  useConversationWorkspace: () => ({
    configured: true,
    catalog: mockCatalog,
    messages: mockWorkspaceMessages,
    activeTurn: mockActiveTurn,
    queuedSends: [],
    selectedConversationId: 'conversation-shell-fixture',
    selectedConversation: { title: 'Fixture Chat' },
    createConversation: mockCreate,
    cancelActiveTurn: mockCancel,
    sendMessage: mockSend,
    refreshCatalog: jest.fn(),
    refreshMessages: jest.fn(),
    removeMessageFromView: jest.fn(),
    removeQueuedSend: jest.fn(),
    reaskLastAssistant: mockReaskLastAssistant,
    resendLastUser: mockResendLastUser,
    messagePage: {hasMore: false},
    conversationModel: mockConversationModel,
    conversationAssistant: mockConversationAssistant,
    tasks: [],
    pendingChoices: mockPendingChoices,
    openedSessions: mockOpenedSessions,

    openedSessionsReady: mockOpenedSessionsReady,
    conversationControlOwner: mockControlOwner ?? (mockOpenedSessions.some(item => !item.mobileControlled) ? 'desktop' : undefined),
    canControlConversation: () => mockCanWrite ?? (!mockOpenedSessions.length || mockOpenedSessions.some(item => item.controlledByThisDevice)),
    selectConversation: mockSelectConversation,
    takeoverConversation: mockTakeoverConversation,
    handoffConversation: mockHandoffConversation,
    closeConversation: mockCloseConversation,
    refreshOpenedSessions: mockRefreshOpenedSessions,
    loadOlderMessages: jest.fn(),
    submitChoice: mockSubmitChoice,
    releaseSelectedConversation: jest.fn(),
  }),
}));
jest.mock('../src/hooks/useAttachmentQueue', () => ({
  useAttachmentQueue: () => ({
    uploads: [],
    busy: false,
    addAudioCapture: jest.fn(),
    markSubmitted: jest.fn(),
  }),
}));
jest.mock('../src/hooks/useAudioRecording', () => ({
  useAudioRecording: (onCapture: typeof mockOnCapture) => {
    mockOnCapture = onCapture;
    return {
      recording: false,
      start: jest.fn(),
      finish: jest.fn(),
      cancel: jest.fn(),
    };
  },
}));

function button(root: TestRenderer.ReactTestRenderer, label: string) {
  // A closing drawer can still contain a non-actionable profile name that
  // matches a sheet option. Never depend on its 180ms animation finishing.
  for (const text of root.root.findAllByType(Text).filter(node => node.props.children === label)) {
    let node = text.parent;
    while (node && typeof node.props.onPress !== 'function') node = node.parent;
    if (node) return node;
  }
  throw new Error(`Missing button ${label}`);
}
beforeEach(() => {
  mockOpenedSessions = [];

  mockOpenedSessionsReady = true;

  mockCatalog = [];

  mockWorkspaceMessages = [];
  mockConversationModel = '';
  mockConversationAssistant = {code: '', name: '', avatarUrl: ''};
  mockActiveTurn = null;
  mockPendingChoices = {};
  mockSubmitChoice.mockClear();
  mockControlOwner = undefined; mockCanWrite = undefined;

  mockSend.mockReset().mockResolvedValue(undefined);
  mockReaskLastAssistant.mockReset().mockResolvedValue(undefined);
  mockResendLastUser.mockClear();
  mockSelectConversation.mockClear();
  mockTakeoverConversation.mockClear();
  mockHandoffConversation.mockClear();
  mockCloseConversation.mockClear();
  mockRefreshOpenedSessions.mockClear();
});

function workspaceProps() {
  return {
    desktop: {id: 'desktop-shell-opened', name: 'Fixture Desktop', status: '在线'} as DesktopRuntime,
    request: jest.fn(async () => ({ok: true, profile: {displayName: 'Fixture'}, configured: true, projects: [], assistants: []})) as RemoteRequest,
    requestTracked: jest.fn() as RemoteTrackedRequest,
    subscribeEvents: () => () => undefined,
    onHome: jest.fn(),
  };
}

function startTab(root: TestRenderer.ReactTestRenderer, label: string) {
  return root.root.findAll(node => node.props.accessibilityRole === 'tab' && node.props.accessibilityLabel === (label === '已打开会话' ? '已打开的会话' : label) && typeof node.props.onPress === 'function')[0];
}

test('coalesces manual refreshes into two metadata reads without hiding populated UI', async () => {
  const props = workspaceProps(); let root: TestRenderer.ReactTestRenderer | undefined;
  let release!: () => void; const gate = new Promise<void>(resolve => {release = resolve;});
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
    const request = props.request as jest.Mock; request.mockClear();
    const fixture = {ok: true, profile: {displayName: 'Fixture'}, configured: true, projects: [], assistants: []};
    request.mockImplementation(async () => {await gate; return fixture;});
    const refresh = root!.root.findAll(node => node.props.accessibilityLabel === '刷新' && typeof node.props.onPress === 'function')[0];
    await act(async () => {refresh.props.onPress(); refresh.props.onPress();});
    expect(request.mock.calls.map(([, method]) => method).sort()).toEqual(['conversation.assistants.list', 'workspace.bootstrap.get']);
    expect(root!.root.findAllByType(ThemedActivityIndicator)).toHaveLength(0);
  } finally {
    await act(async () => {release(); await gate;});
    if (root) await act(async () => root!.unmount());
  }
});
test('a late bootstrap failure from an old connection cannot overwrite the new connection notice', async () => {
  const props = workspaceProps();const rejectOld: Array<(error: Error) => void> = [];
  (props.request as jest.Mock).mockImplementation(() => new Promise((_resolve, reject) => {rejectOld.push(reject);}));
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
  (props.request as jest.Mock).mockResolvedValue({ok: true, profile: {displayName: 'New Fixture'}, projects: [], assistants: []});
  await act(async () => root.update(<WorkspaceShell {...props} desktop={{...props.desktop, connectionGeneration: 2}} />));
  await act(async () => {for (const reject of rejectOld) reject(new Error('remote_request_timeout'));});
  expect(root.root.findAllByType(Text).some(node => String(node.props.children).includes('等待 Desktop 响应超时'))).toBe(false);
  await act(async () => root.unmount());
});


test('defaults to new chat with no opened sessions and keeps only the top refresh action', async () => {
 const props = workspaceProps(); let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
 expect(startTab(root, '新的聊天').props.accessibilityState.selected).toBe(true);
 expect(root.root.findAllByType(TextInput).some(node => node.props.placeholder === '搜索智能体（Agent）、模型或项目')).toBe(true);
 expect(root.root.findAll(node => node.props.accessibilityLabel === '刷新助手路由')).toHaveLength(0);
 expect(root.root.findAllByType(Text).some(node => node.props.children === '开始新的聊天')).toBe(false);
 const refresh = root.root.findAll(node => node.props.accessibilityLabel === '刷新' && typeof node.props.onPress === 'function');
 expect(refresh).toHaveLength(1); mockRefreshOpenedSessions.mockClear();
 await act(async () => refresh[0].props.onPress()); expect(mockRefreshOpenedSessions).toHaveBeenCalledTimes(1);
 await act(async () => startTab(root, '已打开会话').props.onPress());
 expect(root.root.findAllByType(Text).some(node => node.props.children === '暂无已打开会话')).toBe(true);
 await act(async () => root.unmount());
});

test('defaults to opened sessions and preserves a manual new-chat selection during refreshes', async () => {
 openConfigSession(); const props = workspaceProps(); let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
 expect(startTab(root, '已打开会话').props.accessibilityState.selected).toBe(true);
 expect(root.root.findAll(node => node.props.accessibilityLabel === '打开会话 Config Fixture' && node.props.onPress)).toHaveLength(1);
 expect(root.root.findAllByType(TextInput).some(node => node.props.placeholder === '搜索智能体（Agent）、模型或项目')).toBe(false);
 await act(async () => startTab(root, '新的聊天').props.onPress());
 mockOpenedSessions = [...mockOpenedSessions, {conversationId: 'second-fixture', title: 'Second'}];
 await act(async () => root.update(<WorkspaceShell {...props} />));
 expect(startTab(root, '新的聊天').props.accessibilityState.selected).toBe(true);
 await act(async () => root.unmount());
});

test('chooses the default after the first opened-session response but never overrides an earlier tab click', async () => {
 for (const manual of [false, true]) {
  mockOpenedSessions = []; mockOpenedSessionsReady = false;
  const props = workspaceProps(); let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
  if (manual) await act(async () => startTab(root, '新的聊天').props.onPress());
  openConfigSession(); mockOpenedSessionsReady = true;
  await act(async () => root.update(<WorkspaceShell {...props} />));
  expect(startTab(root, manual ? '新的聊天' : '已打开会话').props.accessibilityState.selected).toBe(true);
  await act(async () => root.unmount());
 }
});

test('a confirmed empty default stays new when a background list later gains sessions', async () => {
 const props = workspaceProps(); let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
 openConfigSession(); await act(async () => root.update(<WorkspaceShell {...props} />));
 expect(startTab(root, '新的聊天').props.accessibilityState.selected).toBe(true);
 await act(async () => root.unmount());
});

test('reselects the appropriate default when returning from a chat or reopening the workspace', async () => {
 openConfigSession(); const props = workspaceProps(); let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
 await act(async () => startTab(root, '新的聊天').props.onPress());
 await act(async () => root.update(<WorkspaceShell {...props} visible={false} />));
 await act(async () => root.update(<WorkspaceShell {...props} visible />));
 expect(startTab(root, '已打开会话').props.accessibilityState.selected).toBe(true);
 await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '打开会话 Config Fixture' && node.props.onPress)[0].props.onPress());
 await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '打开侧边栏' && node.props.onPress)[0].props.onPress());
 await act(async () => button(root, '新的聊天').props.onPress());
 expect(startTab(root, '新的聊天').props.accessibilityState.selected).toBe(true);
 mockOpenedSessions = [];
 await act(async () => root.update(<WorkspaceShell {...props} visible={false} />));
 await act(async () => root.update(<WorkspaceShell {...props} visible />));
 expect(startTab(root, '新的聊天').props.accessibilityState.selected).toBe(true);
 await act(async () => root.unmount());
});


test('adds statistics to the left without changing default navigation or acquiring conversation control', async () => {
 const props = workspaceProps(), request = props.request as jest.Mock;
 const base = request.getMockImplementation()!;
 request.mockImplementation((id, method, params) => method === 'workspace.usage.get' ? Promise.resolve(usageFixture()) : base(id, method, params));
 let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
 const tabs = root.root.findAll(node => node.props.accessibilityRole === 'tab' && node.props.onPress);
 expect(tabs.map(tab => tab.props.accessibilityLabel)).toEqual(['数据统计', '新的聊天', '已打开的会话']);
 expect(startTab(root, '新的聊天').props.accessibilityState.selected).toBe(true);
 expect(request.mock.calls.some(call => call[1] === 'workspace.usage.get')).toBe(false);
 mockCreate.mockClear(); mockTakeoverConversation.mockClear(); request.mockClear();
 await act(async () => startTab(root, '数据统计').props.onPress());
 expect(request.mock.calls.map(call => call[1])).toEqual(['workspace.usage.get']);
 expect(mockCreate).not.toHaveBeenCalled(); expect(mockTakeoverConversation).not.toHaveBeenCalled();
 await act(async () => button(root, '最近7天').props.onPress());
 await act(async () => startTab(root, '新的聊天').props.onPress());
 await act(async () => startTab(root, '数据统计').props.onPress());
 expect(request).toHaveBeenLastCalledWith(props.desktop.id, 'workspace.usage.get', expect.objectContaining({range: '7d'}), 20000);
 await act(async () => root.unmount());
});


test('swiping and pressing bookmarks share one selection and show the corresponding page', async () => {
 openConfigSession(); let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />);});
 const swipe = () => root.root.findByType(ChatStartSwipe);
 expect(swipe().props.selected).toBe('opened');
 await act(async () => swipe().props.onSelect('new'));
 expect(startTab(root, '新的聊天').props.accessibilityState.selected).toBe(true);
 expect(root.root.findAllByType(TextInput).some(node => node.props.placeholder === '搜索智能体（Agent）、模型或项目')).toBe(true);
 await act(async () => startTab(root, '已打开会话').props.onPress());
 expect(swipe().props.selected).toBe('opened');
 expect(root.root.findAll(node => node.props.accessibilityLabel === '打开会话 Config Fixture' && node.props.onPress)).toHaveLength(1);
 await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '打开会话 Config Fixture' && node.props.onPress)[0].props.onPress());
 expect(root.root.findAllByType(ChatStartSwipe)).toHaveLength(0);
 await act(async () => root.unmount());
});


test('each drawer entry directly selects its own tab even when opened sessions exist', async () => {
 openConfigSession(); const props = workspaceProps(); let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
 await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '打开侧边栏' && node.props.onPress)[0].props.onPress());
 await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '新的聊天' && node.props.accessibilityRole === 'button' && node.props.onPress)[0].props.onPress());
 expect(startTab(root, '新的聊天').props.accessibilityState.selected).toBe(true);
 await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '打开侧边栏' && node.props.onPress)[0].props.onPress());
 await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '已打开会话' && node.props.onPress)[0].props.onPress());
 expect(startTab(root, '已打开会话').props.accessibilityState.selected).toBe(true);
 expect(root.root.findAll(node => node.props.accessibilityLabel === '键盘避让面板 已打开会话')).toHaveLength(0);
 expect(root.root.findAllByType(Text).some(node => node.props.children === '打开的会话')).toBe(false);
 await act(async () => root.unmount());
});

test('keeps the theme shortcut out of conversation headers', async () => {
 openConfigSession(); let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />);});
 expect(root.root.findAll(node => node.props.accessibilityLabel === '主题设置' && node.props.onPress)).toHaveLength(1);
 await enterFixtureChat(root);
 expect(root.root.findAll(node => node.props.accessibilityLabel === '主题设置' && node.props.onPress)).toHaveLength(0);
 expect(root.root.findAll(node => node.props.accessibilityLabel === '刷新' && node.props.onPress)).toHaveLength(1);
 await act(async () => root.unmount());
});


test('top theme button sits before refresh and changes the global Mobile theme while offline', async () => {
 const load = jest.spyOn(themePreferenceStore, 'load').mockResolvedValue('system');
 const save = jest.spyOn(themePreferenceStore, 'save').mockResolvedValue(undefined);
 const props = workspaceProps(); props.desktop.status = '离线';
 let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<ThemeProvider><WorkspaceShell {...props} /></ThemeProvider>);});
 const topActions = root.root.findAll(node => typeof node.props.onPress === 'function' && ['主题设置', '刷新'].includes(node.props.accessibilityLabel));
 expect(topActions.map(node => node.props.accessibilityLabel)).toEqual(['主题设置', '刷新']);
 expect(topActions[0].props.disabled).not.toBe(true);
 await act(async () => topActions[0].props.onPress());
 expect(root.root.findByType(AppearanceSettings).props.visible).toBe(true);
 for (const [label, mode] of [['深色', 'dark'], ['浅色', 'light'], ['跟随系统', 'system']] as const) {
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === `外观 ${label}` && node.props.onPress)[0].props.onPress());
  expect(save).toHaveBeenLastCalledWith(mode);
  expect(root.root.findAll(node => node.props.accessibilityLabel === `外观 ${label}` && node.props.onPress)[0].props.accessibilityState.checked).toBe(true);
  if (mode !== 'system') expect(StyleSheet.flatten(root.root.findAll(node => node.props.accessibilityLabel === '外观设置' && node.props.style)[0].props.style).backgroundColor).toBe(palettes[mode].background);
 }
 await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '关闭外观设置' && node.props.onPress)[0].props.onPress());
 expect(root.root.findAllByType(AppearanceSettings)).toHaveLength(0);
 await act(async () => root.unmount()); load.mockRestore(); save.mockRestore();
});


test('drawer opened-session entry routes to the tab page without opening a separate sheet', async () => {
 const props = workspaceProps(); let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
 await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '打开侧边栏' && node.props.onPress)[0].props.onPress());
 await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '已打开会话' && node.props.onPress)[0].props.onPress());
 expect(startTab(root, '已打开会话').props.accessibilityState.selected).toBe(true);
 expect(root.root.findAll(node => node.props.accessibilityLabel === '键盘避让面板 已打开会话')).toHaveLength(0);
 await act(async () => root.unmount());
});


test('attachment actions have identical natural row geometry, matching vector icons and explicit separation', async () => {
 openConfigSession(); let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />);}); await enterFixtureChat(root);
 await act(async () => button(root, '＋').props.onPress());
 const labels = ['从照片选择', '选择文件', '拍照发送'];
 const rows = labels.map(label => root.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0]);
 expect(rows.every(row => Boolean(row))).toBe(true);
 expect(rows.map(row => StyleSheet.flatten(row.props.style))).toEqual(Array(3).fill(StyleSheet.flatten(rows[0].props.style)));
 expect(StyleSheet.flatten(rows[0].props.style)).toMatchObject({minHeight: 56, flexGrow: 0, flexShrink: 0});
 expect(StyleSheet.flatten(rows[0].parent!.props.style).gap).toBe(10);
 const {AppIcon} = require('../src/components/AppIcon');
 expect(rows.map(row => row.findByType(AppIcon).props.size)).toEqual([22, 22, 22]);
 await act(async () => root.unmount());
});

test('shows the current model logo and selects the actionable model despite an exiting drawer with the same profile name', async () => {
 openConfigSession(); mockConversationModel = 'provider|gpt-fixture'; const props = configFixture(); let root!: TestRenderer.ReactTestRenderer;
 // Keep the colliding profile text mounted deterministically, as SlidingDrawer
 // does until its close-animation callback; Linux can reach the sheet first.
 await act(async () => {root = TestRenderer.create(<View><Text>Fixture</Text><WorkspaceShell {...props} /></View>);}); await enterFixtureChat(root);
 const {ModelLogo} = require('../src/components/ModelLogo');
 const composer = root.root.findAll(node => node.props.accessibilityLabel === '选择模型' && node.props.onPress)[0];
 expect(composer.findByType(ModelLogo).props.model).toBe('provider|gpt-fixture');
 expect(StyleSheet.flatten(composer.props.style)).toMatchObject({minWidth: 36, minHeight: 40});
 await act(async () => composer.props.onPress());
 const row = button(root, 'Fixture'); expect(row.findByType(ModelLogo).props).toMatchObject({model: 'fixture|model', enabled: true});
 const rows: any[] = []; const visit = (node: any) => {if (!node) return; if (Array.isArray(node)) {node.forEach(visit); return;} if (node.children?.[0]?.props?.testID === 'model-logo-slot') rows.push(node); node.children?.forEach(visit);}; visit(root.toJSON());
 expect(rows.some(node => JSON.stringify(node).includes('Fixture'))).toBe(true);
 await act(async () => row.props.onPress());
 expect(root.root.findAll(node => node.props.accessibilityLabel === '选择模型' && node.props.onPress)[0].findByType(ModelLogo).props.model).toBe('fixture|model');
 await act(async () => root.unmount());
});


const visualMessages = (root: TestRenderer.ReactTestRenderer) => root.root.findByType(ConversationMessageList).props.messages
  .flatMap((row: {entries: any[]}) => row.entries);

async function openWork(root: TestRenderer.ReactTestRenderer) {
 const header = root.root.findAll(node => typeof node.props.accessibilityLabel === 'string' &&
   node.props.accessibilityLabel.startsWith('工作过程：') && typeof node.props.onPress === 'function')[0];
 expect(header).toBeDefined();
 expect(header.props.accessibilityState.expanded).toBe(false);
 await act(async () => header.props.onPress());
}

async function selectMessage(root: TestRenderer.ReactTestRenderer, id: string) {
 const target = root.root.findAll(node => node.props.accessibilityLabel === `消息操作 ${id}` && typeof node.props.onPress === 'function')[0];
 expect(target).toBeDefined();
 await act(async () => target.props.onPress());
}

test.each(['send', 'reask'] as const)('shows one inline loading indicator immediately after %s, without creating or hiding message bubbles', async action => {
 openConfigSession(); const props = workspaceProps(); let root!: TestRenderer.ReactTestRenderer;
 mockWorkspaceMessages = [{messageId: 'previous-reply', uiMessageId: 'previous-reply', role: 'assistant', order: 1, payload: {content: 'previous full reply', aiName: 'Previous Model', toolCalls: [], reasoningContent: '', timestamp: '', completedTimestamp: ''}}];
 let resolveReceipt!: () => void;
 const receipt = new Promise<void>(resolve => {resolveReceipt = resolve;});
 const operation = action === 'send' ? mockSend : mockReaskLastAssistant;
 operation.mockImplementationOnce(async () => {
  mockActiveTurn = {requestId: 'loading-request', conversationId: 'conversation-shell-fixture', event: 'conversation.command.pending', terminal: false};
  root.update(<WorkspaceShell {...props} />);
  await receipt;
 });
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);}); await enterFixtureChat(root);
 const indicators = () => root.root.findAllByType(ConversationLoading);
 expect(indicators()).toHaveLength(0);
 let dispatched: Promise<void> | undefined;
 if (action === 'send') {
  await act(async () => root.root.findAllByType(TextInput).find(node => node.props.placeholder === '输入消息与 AI 聊天')!.props.onChangeText('new request'));
  await act(async () => {dispatched = root.root.findAll(node => node.props.accessibilityLabel === '发送' && typeof node.props.onPress === 'function')[0].props.onPress();});
 } else {
  await selectMessage(root, 'previous-reply');
  await act(async () => {dispatched = root.root.findAll(node => node.props.accessibilityLabel === '重答' && node.props.onPress)[0].props.onPress();});
 }
 expect(indicators()).toHaveLength(1);
 expect(root.root.findByType(ConversationMessageList).props.messages).toHaveLength(1);
 expect(JSON.stringify(root.toJSON())).toContain('previous full reply');
 expect(root.root.findAllByType(View).filter(node => node.props.testID === 'message-bubble-previous-reply')).toHaveLength(1);
 expect(root.root.findAll(node => node.props.accessibilityLabel === '停止' && typeof node.props.onPress === 'function')[0].props.disabled).not.toBe(true);
 await act(async () => {resolveReceipt(); await dispatched;});
 expect(indicators()).toHaveLength(1); // An ACK is not the end of generation.
 mockActiveTurn = {...mockActiveTurn, event: 'assistant.delta', text: 'incoming', terminal: false};
 await act(async () => root.update(<WorkspaceShell {...props} />)); expect(indicators()).toHaveLength(1);
 mockActiveTurn = {...mockActiveTurn, event: 'assistant.completed', terminal: true};
 await act(async () => root.update(<WorkspaceShell {...props} />)); expect(indicators()).toHaveLength(0);
 expect(visualMessages(root)).toEqual(mockWorkspaceMessages);
 await act(async () => root.unmount());
});

test.each(['assistant.failed', 'assistant.cancelled', 'conversation.operation.failed'])('removes reply loading on %s without removing existing content', async event => {
 openConfigSession(); const props = workspaceProps(); let root!: TestRenderer.ReactTestRenderer;
 mockActiveTurn = {requestId: 'active-loading', conversationId: 'conversation-shell-fixture', terminal: false};
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);}); await enterFixtureChat(root);
 const loading = () => root.root.findAllByType(ConversationLoading);
 expect(loading()).toHaveLength(1);
 mockActiveTurn = {...mockActiveTurn, event, terminal: true};
 await act(async () => root.update(<WorkspaceShell {...props} />)); expect(loading()).toHaveLength(0);
 await act(async () => root.unmount());
});

test('hides loading while offline or viewing a different conversation, then restores a still-active request on reconnect', async () => {
 openConfigSession(); const props = workspaceProps(); let root!: TestRenderer.ReactTestRenderer;
 mockActiveTurn = {requestId: 'active-loading', conversationId: 'conversation-shell-fixture', terminal: false};
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);}); await enterFixtureChat(root);
 const loading = () => root.root.findAllByType(ConversationLoading);
 expect(loading()).toHaveLength(1);
 await act(async () => root.update(<WorkspaceShell {...props} desktop={{...props.desktop, status: '离线'}} />)); expect(loading()).toHaveLength(0);
 await act(async () => root.update(<WorkspaceShell {...props} />)); expect(loading()).toHaveLength(1);
 mockActiveTurn = {...mockActiveTurn, conversationId: 'other-conversation'};
 await act(async () => root.update(<WorkspaceShell {...props} />)); expect(loading()).toHaveLength(0);
 await act(async () => root.unmount());
});


test('shows recorded audio upload progress before the send completes', async () => {
  openConfigSession(); mockSend.mockClear();
  const {uploadAudioCapture} = require('../src/services/mediaAttachment');
  let complete!: (value: unknown) => void;
  uploadAudioCapture.mockImplementationOnce((options: any) => {options.onProgress({stage: 'uploading', bytes: 5, total: 10}); return new Promise(resolve => {complete = resolve;});});
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />);});
  let operation!: Promise<unknown>;
  await act(async () => {operation = mockOnCapture!({captureId: 'synthetic-recording'});});
  expect(JSON.stringify(root.toJSON())).toContain('录音上传中 50%');
  expect(mockSend).not.toHaveBeenCalled();
  await act(async () => {complete({uploadId: 'recorded-upload'}); await operation;});
  expect(mockSend).toHaveBeenCalledWith('', ['recorded-upload']);
  expect(JSON.stringify(root.toJSON())).not.toContain('录音上传中');
  await act(async () => root.unmount());
});


test('forks from the message action and navigates only after confirmed completion', async () => {
  openConfigSession();
  const props = workspaceProps();
  mockWorkspaceMessages = [{messageId: 'fork-message', uiMessageId: 'ui-fork-message', role: 'user', order: 1,
    payload: {content: 'synthetic fork target', reasoningContent: '', timestamp: '', completedTimestamp: '', toolCalls: []}}];
  (props.requestTracked as jest.Mock).mockReturnValue({requestId: 'request-fork-mobile', response: Promise.resolve({ok: true})});
  const originalRequest = props.request;
  props.request = jest.fn(async (id: string, method: string, params: any) => method === 'conversation.request.get'
    ? {requestId: 'request-fork-mobile', terminal: true, event: 'conversation.operation.completed', result: {forkedConversationId: 'forked-mobile-fixture'}}
    : originalRequest(id, method, params)) as RemoteRequest;
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
  await enterFixtureChat(root);
  mockSelectConversation.mockClear();
  await selectMessage(root, 'ui-fork-message');
  const fork = root.root.findAll(node => node.props.accessibilityLabel === 'Fork会话' && typeof node.props.onPress === 'function')[0];
  expect(fork).toBeDefined();
  await act(async () => {await fork.props.onPress();});
  expect(props.requestTracked).toHaveBeenCalledWith(props.desktop.id, 'conversation.message.fork', expect.objectContaining({uiMessageId: 'ui-fork-message'}), 30000);
  expect(mockSelectConversation).toHaveBeenCalledWith('forked-mobile-fixture');
  await act(async () => root.unmount());
});


test('renders document cards separately and edits only prose, never file labels or extracted content', async () => {
  openConfigSession();
  const props = workspaceProps();
  mockActiveTurn = {requestId: 'fixture-edit-live', conversationId: 'conversation-shell-fixture', terminal: false};
  mockWorkspaceMessages = [{messageId: 'mixed-files', uiMessageId: 'ui-mixed-files', role: 'user', order: 1,
    payload: {content: [{type: 'text', text: '我正在写论文'}, {type: 'file', name: 'fixture.docx', previewable: false}, {type: 'text', text: 'file name:fixture.xlsx\nfile content:\nSYNTHETIC_XLSX_BODY\nfile end'}], reasoningContent: '', timestamp: '', completedTimestamp: '', toolCalls: []}}];
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  expect(root.root.findAll(node => node.props.accessibilityLabel === '消息文件附件').length).toBeGreaterThan(0);
  expect(root.root.findAllByType(Text).some(node => node.props.children === 'fixture.docx')).toBe(true);
  expect(root.root.findAllByType(Text).some(node => node.props.children === 'fixture.xlsx')).toBe(true);
  await selectMessage(root, 'ui-mixed-files');
  const edit = root.root.findAll(node => node.props.accessibilityLabel === '编辑消息' && typeof node.props.onPress === 'function')[0];
  expect(edit.props.disabled).toBe(false);
  expect(root.root.findAll(node => node.props.accessibilityLabel === '删除消息')[0].props.disabled).toBe(true);
  await act(async () => edit.props.onPress());
  const editor = root.root.findAllByType(TextInput).find(node => node.props.placeholder === '输入消息内容')!;
  expect(editor.props.value).toBe('我正在写论文');
  expect(editor.props.value).not.toContain('fixture');
  await act(async () => root.unmount());
});


test('history model labels belong to each message across config changes, new replies and reentry', async () => {
 openConfigSession(); mockConversationAssistant = {code: '', name: 'Fixture Assistant', avatarUrl: ''};
 mockConversationModel = 'Current Provider | current-model';
 const payload = {reasoningContent: '', toolCalls: [], timestamp: '', completedTimestamp: '', voiceName: ''};
 mockWorkspaceMessages = [
  {messageId: 'model-a', uiMessageId: 'model-a', role: 'assistant', order: 1, payload: {...payload, content: 'reply A', answerStage: 'final', aiName: 'Provider A|model-a'}},
  {messageId: 'model-b', uiMessageId: 'model-b', role: 'assistant', order: 2, payload: {...payload, content: 'reply B', answerStage: 'final', aiName: 'Provider B | model-b'}},
 ];
 const props = workspaceProps(); let root!: TestRenderer.ReactTestRenderer;
 const label = (id: string) => root.root.findAllByType(Text).filter(node => node.props.accessibilityLabel === `回复模型 ${id}`).map(node => node.props.children);
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);}); await enterFixtureChat(root);
 expect(label('model-a')).toEqual(['Provider A|model-a']); expect(label('model-b')).toEqual(['Provider B | model-b']);
 const original = JSON.stringify(mockWorkspaceMessages);
 mockConversationModel = 'Changed Provider | changed-model';
 await act(async () => root.update(<WorkspaceShell {...props} />));
 expect(label('model-a')).toEqual(['Provider A|model-a']); expect(label('model-b')).toEqual(['Provider B | model-b']);
 expect(JSON.stringify(mockWorkspaceMessages)).toBe(original);
 mockWorkspaceMessages = [...mockWorkspaceMessages, {messageId: 'model-c', uiMessageId: 'model-c', role: 'assistant', order: 3, payload: {...payload, content: 'reply C', answerStage: 'final', aiName: mockConversationModel}}];
 await act(async () => root.update(<WorkspaceShell {...props} />));
 expect(label('model-a')).toEqual(['Provider A|model-a']); expect(label('model-c')).toEqual(['Changed Provider | changed-model']);
 await act(async () => root.unmount());
 mockWorkspaceMessages = JSON.parse(JSON.stringify(mockWorkspaceMessages));
 mockConversationModel = 'Reopened Provider | later-model';
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);}); await enterFixtureChat(root);
 expect(label('model-a')).toEqual(['Provider A|model-a']); expect(label('model-b')).toEqual(['Provider B | model-b']); expect(label('model-c')).toEqual(['Changed Provider | changed-model']);
 const {ModelLogo} = require('../src/components/ModelLogo');
 expect(root.root.findAll(node => node.props.accessibilityLabel === '选择模型' && node.props.onPress)[0].findByType(ModelLogo).props.model).toBe(mockConversationModel);
 await act(async () => root.unmount());
});

test('history without a model snapshot never borrows the current model or invents a label', async () => {
 openConfigSession(); mockConversationModel = 'Unrelated Provider | unrelated-model';
 mockConversationAssistant = {code: '', name: 'Fixture Assistant', avatarUrl: ''};
 mockWorkspaceMessages = [{messageId: 'legacy-no-model', uiMessageId: 'legacy-no-model', role: 'assistant', order: 1, payload: {content: 'legacy reply', reasoningContent: '', timestamp: '', completedTimestamp: '', toolCalls: [], aiName: '', voiceName: ''}}];
 const props = workspaceProps(); let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);}); await enterFixtureChat(root);
 expect(root.root.findAllByType(Text).some(node => node.props.children === mockConversationModel)).toBe(false);
 expect(root.root.findAll(node => node.props.accessibilityLabel === '回复模型 legacy-no-model')).toHaveLength(0);
 mockConversationModel = 'Changed Provider | changed-model'; await act(async () => root.update(<WorkspaceShell {...props} />));
 expect(root.root.findAllByType(Text).some(node => node.props.children === mockConversationModel)).toBe(false);
 await act(async () => root.unmount());
});


test('document attachments have natural vertical height and assistant replies keep one adaptive-width bubble', async () => {
 openConfigSession();
 const reply = '> 文档分析\n\n' + Array.from({length: 7}, (_, i) => `- 第${i}项\n  - 子项正文\n\n`).join('') + '| 章节 | 内容 | 状态 | 原文 | 建议 |\n|---|---|---|---|---|\n| A | B | C | D | E |\n\n回复末尾保留';
 const base = {reasoningContent: '', toolCalls: [], timestamp: '', completedTimestamp: ''};
 mockWorkspaceMessages = [{messageId: 'doc-user', uiMessageId: 'doc-user', role: 'user', order: 1, payload: {...base, content: [{type: 'text', text: '分析文档'}, {type: 'file', name: 'synthetic.docx'}]}}, {messageId: 'doc-assistant', uiMessageId: 'doc-assistant', role: 'assistant', order: 2, payload: {...base, content: [{type: 'text', text: reply}]}}];
 let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />);});
 await enterFixtureChat(root);
 const bubble = root.root.findAllByType(View).filter(node => node.props.testID === 'message-bubble-doc-assistant');
 expect(bubble).toHaveLength(1); expect(StyleSheet.flatten(bubble[0].props.style)).toMatchObject({maxWidth: '100%', flexGrow: 0, flexShrink: 0});
 const attachment = root.root.findAllByType(Text).find(node => node.props.children === 'synthetic.docx')!;
 expect(StyleSheet.flatten(attachment.parent!.props.style)).toMatchObject({flexDirection: 'row', flexGrow: 0, flexShrink: 0});
 const output = JSON.stringify(root.toJSON());
 expect(output).toContain('回复末尾保留'); expect(output).not.toContain('文件内容已保留'); expect(output).not.toContain('编辑正文不会');
 for (const id of ['doc-user', 'doc-assistant']) {
   await selectMessage(root, id);
   expect(root.root.findAll(node => node.props.accessibilityLabel === '复制消息' && typeof node.props.onPress === 'function')).toHaveLength(1);
 }
 await act(async () => root.unmount());
});


test('long multi-block replies keep one message identity and the following message visible', async () => {
 openConfigSession();
 const long = Array.from({length: 32}, (_, i) => `## Section ${i}\n\n正文\n\n\`\`\`text\nrow-${i}\n\`\`\`\n\n`).join('') + '| A | B |\n|---|---|\n| x | y |\n\n长回复末尾';
 const payload = {content: long, reasoningContent: '', toolCalls: [], timestamp: '', completedTimestamp: ''};
 mockWorkspaceMessages = [{messageId: 'long-fixture', uiMessageId: 'long-fixture', role: 'assistant', order: 1, payload}, {messageId: 'after-long-fixture', uiMessageId: 'after-long-fixture', role: 'user', order: 2, payload: {...payload, content: '后续消息仍在'}}];
 let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />);});
 await enterFixtureChat(root);
 expect(root.root.findAll(node => node.props.testID === 'markdown-surface-segment')).toHaveLength(0);
 expect(root.root.findAllByType(require('react-native').View).filter(node => node.props.testID === 'message-bubble-long-fixture')).toHaveLength(1);
 expect(root.root.findAll(node => node.props.testID === 'message-row-after-long-fixture').length).toBeGreaterThan(0);
 expect(JSON.stringify(root.toJSON())).toContain('长回复末尾'); expect(JSON.stringify(root.toJSON())).toContain('后续消息仍在');
 await act(async () => root.unmount());
});

test('sorts session MCP and Skill by display name without mutating source', () => {
 const items = [{id: 'z', name: 'Zebra', tags: [], preset: true}, {id: 'a10', name: 'Alpha10', tags: [], preset: false}, {id: 'a2', name: 'Alpha2', tags: [], preset: true}];
 expect(filterSessionMcpServers(items, ['z']).map(item => item.id)).toEqual(['a2', 'a10', 'z']);
 expect(filterSessionSkills(items).map(item => item.id)).toEqual(['a2', 'a10', 'z']);
 expect(items.map(item => item.id)).toEqual(['z', 'a10', 'a2']);
});


test('session MCP type aliases match 内置 and builtin equally with and without newer metadata', () => {
 const servers = [{id: 'tools', name: '工具', tags: [], preset: false, transport: 'builtin'}, {id: 'builtin_files', name: '文件', tags: [], preset: false}, {id: 'other', name: '远程', tags: [], preset: true, transport: 'sse'}];
 for (const query of ['内置', 'builtin', 'BUILTIN']) expect(filterSessionMcpServers(servers, [], {query}).map(item => item.id)).toEqual(['tools', 'builtin_files']);
 expect(filterSessionMcpServers(servers, ['tools'], {query: '内置', quickFilter: 'selected'}).map(item => item.id)).toEqual(['tools']);
 expect(filterSessionMcpServers(servers, [], {query: '内置', quickFilter: 'preset'})).toHaveLength(0);
});


test('filters session MCP options by quick filter and keyword, including configuration tags', () => {
  const servers = [
    {id: 'mcp-research-preset', name: '研究 MCP', tags: ['Research', '知识库'], preset: true},
    {id: 'mcp-files-selected', name: '文件 MCP', tags: ['文件'], preset: false},
    {id: 'mcp-research-other', name: '其他研究 MCP', tags: ['Research'], preset: false},
  ];

  expect(filterSessionMcpServers(servers, ['mcp-files-selected'], {
    quickFilter: 'all',
    query: 'Research',
  }).map(item => item.id)).toEqual(['mcp-research-other', 'mcp-research-preset']);
  expect(filterSessionMcpServers(servers, ['mcp-files-selected'], {
    quickFilter: 'selected',
  }).map(item => item.id)).toEqual(['mcp-files-selected']);
  expect(filterSessionMcpServers(servers, ['mcp-files-selected'], {
    quickFilter: 'preset',
    query: '知识库',
  }).map(item => item.id)).toEqual(['mcp-research-preset']);
  expect(filterSessionMcpServers(servers, ['mcp-files-selected'], {
    quickFilter: 'preset',
    query: '文件',
  })).toEqual([]);
});


test('filters session Skill options by safe display name only', () => {
  const skills = [
    {id: 'skill-research', name: 'Research Notes'},
    {id: 'skill-release', name: '发布检查'},
  ];
  expect(filterSessionSkills(skills, 'research').map(item => item.id)).toEqual(['skill-research']);
  expect(filterSessionSkills(skills, '发布').map(item => item.id)).toEqual(['skill-release']);
  expect(filterSessionSkills(skills, 'missing')).toEqual([]);
});

test('only scrolls to the composer while a visible keyboard moves upward, never while it closes', () => {
  expect(keyboardFrameNeedsComposerScroll(null, 480, 320)).toBe(true);
  expect(keyboardFrameNeedsComposerScroll(480, 430, 370)).toBe(true);
  expect(keyboardFrameNeedsComposerScroll(430, 480, 320)).toBe(false);
  expect(keyboardFrameNeedsComposerScroll(430, 800, 0)).toBe(false);
});


test('keeps pinned geometry and message navigation within the visible message range', () => {
  expect(isPinnedToBottom(452, 500, 1000)).toBe(true);
  expect(isPinnedToBottom(450, 500, 1000)).toBe(false);
  expect(isPinnedToBottom(420, 500, 1000, 96)).toBe(true);
  expect(adjacentMessageIndex(0, 3, -1)).toBe(0);
  expect(adjacentMessageIndex(1, 3, 1)).toBe(2);
  expect(adjacentMessageIndex(2, 3, 1)).toBe(2);
  expect(adjacentMessageIndex(0, 0, 1)).toBe(-1);
});


async function scrollFixtureChat(root: TestRenderer.ReactTestRenderer) {
  const list = root.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === '聊天消息列表')!;
  await act(async () => {
    list.props.onScrollBeginDrag();
    list.props.onScroll({nativeEvent: {contentOffset: {y: 56}, layoutMeasurement: {height: 300}, contentSize: {height: 600}}});
    list.props.onScrollEndDrag();
  });
}

async function confirmFixtureControl(root: TestRenderer.ReactTestRenderer, label: string) {
  const dialog = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  try {
    const control = root.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];
    expect(control.props.disabled).not.toBe(true);
    await act(async () => control.props.onPress());
    const confirm = dialog.mock.lastCall?.[2]?.find(action => action.text === '确定');
    expect(confirm).toBeDefined();
    await act(async () => confirm?.onPress?.());
  } finally {dialog.mockRestore();}
}

test('keeps the real directory bubble followed by user, tool and assistant messages with one navigator', async () => {
  openConfigSession();
  const props = workspaceProps();
  const payload = {content: directoryMessage, reasoningContent: '', timestamp: '', completedTimestamp: '', toolCalls: []};
  mockWorkspaceMessages = [
    {messageId: 'directory', uiMessageId: 'directory-ui', role: 'assistant', order: 1, payload},
    {messageId: 'after-user', uiMessageId: 'after-user-ui', role: 'user', order: 2, payload: {...payload, content: '后续用户消息'}},
    {messageId: 'after-tool', uiMessageId: 'after-tool-ui', role: 'assistant', order: 3, payload: {...payload, content: '', toolCalls: [{id: 'after-directory-tool', name: 'synthetic_tool', status: 'finished'}]}},
    {messageId: 'after-reply', uiMessageId: 'after-reply-ui', role: 'assistant', order: 4, payload: {...payload, content: '目录之后的回复'}},
  ];
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
  await enterFixtureChat(root);
  expect(visualMessages(root).map((row: any) => row.uiMessageId)).toEqual(['directory-ui', 'after-user-ui', 'after-tool-ui', 'after-reply-ui']);
  expect(JSON.stringify(root.toJSON())).toContain('后续用户消息');
  expect(JSON.stringify(root.toJSON())).toContain('目录之后的回复');
  expect(root.root.findAll(node => typeof node.type === 'string' && node.props.accessibilityLabel === '消息导航居中区域')).toHaveLength(0);
  await scrollFixtureChat(root);
  expect(root.root.findAll(node => typeof node.type === 'string' && node.props.accessibilityLabel === '消息导航居中区域')).toHaveLength(1);
  expect(root.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === '代码横向滚动')?.props.removeClippedSubviews).toBe(false);
  await act(async () => root.unmount());
});


test('work timer crosses a gap between tool rows and stops when the request completes', async () => {
  jest.useFakeTimers();
  openConfigSession();
  const props = workspaceProps();
  const first = {messageId: 'first', uiMessageId: 'ui-first', role: 'assistant', order: 1,
    payload: {content: '', status: 'end', answerStage: 'process', startTime: Date.now() - 14000, endTime: Date.now() - 7000,
      toolCalls: [{id: 'one', name: 'tool_one', status: 'finished'}]}};
  mockWorkspaceMessages = [first];
  mockActiveTurn = {conversationId: 'conversation-shell-fixture', requestId: 'live', terminal: false,
    streamingUiMessageId: 'ui-next', previousStreamingUiMessageId: 'ui-first'};
  let root!: TestRenderer.ReactTestRenderer;
  const hasTime = (value: string) => root.root.findAllByType(Text).some(node => node.props.children === value);
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
    await enterFixtureChat(root);
    expect(hasTime('14 秒')).toBe(true);
    expect(root.root.findAllByType(ConversationLoading)).toHaveLength(0);
    await act(async () => {jest.advanceTimersByTime(1000);});
    expect(hasTime('15 秒')).toBe(true);
    mockWorkspaceMessages = [first, {...first, order: 2, messageId: 'next', uiMessageId: 'ui-next',
      payload: {...first.payload, endTime: Date.now(), toolCalls: [{id: 'two', name: 'tool_two', status: 'executing'}]}}];
    await act(async () => root.update(<WorkspaceShell {...props} />));
    expect(root.root.findAll(node => node.props.accessibilityLabel === '工作过程：调用 tool_two').length).toBeGreaterThan(0);
    mockActiveTurn = {...mockActiveTurn, terminal: true};
    await act(async () => root.update(<WorkspaceShell {...props} />));
    await act(async () => {jest.advanceTimersByTime(2000);});
    expect(hasTime('15 秒')).toBe(true);
  } finally {await act(async () => root?.unmount()); jest.useRealTimers();}
});

test('stream notifications never manufacture original messages or reset expanded tool details', async () => {
  openConfigSession();
  const props = workspaceProps();
  const tool = {id: 'first-tool', name: 'first_tool', status: 'executing', arguments: '[参数已隐藏]'};
  mockActiveTurn = {requestId: 'request-live', conversationId: 'conversation-shell-fixture', segmentId: 'segment-one', text: 'live text not in page', reasoning: 'live thinking not in page', toolCalls: [tool], terminal: false};
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  const list = () => root.root.findByType(ConversationMessageList);
  expect(list().props.messages).toEqual([]);
  const payload = {content: '', reasoningContent: 'Desktop thinking', timestamp: '', completedTimestamp: '', toolCalls: [tool]};
  mockWorkspaceMessages = [
    {messageId: 'canonical-one', uiMessageId: 'real-ui-one', role: 'assistant', order: 1, payload},
    {messageId: 'canonical-two', uiMessageId: 'real-ui-two', role: 'assistant', order: 2, payload: {...payload, toolCalls: [{id: 'second-tool', name: 'second_tool', status: 'executing'}]}},
  ];
  await act(async () => root.update(<WorkspaceShell {...props} />));
  const keys = () => visualMessages(root).map((message: any) => message.uiMessageId);
  expect(keys()).toEqual(['real-ui-one', 'real-ui-two']);
  expect(visualMessages(root).map((message: any) => message.payload.toolCalls.map((call: any) => call.id))).toEqual([['first-tool'], ['second-tool']]);
  await openWork(root);
  const detailsButton = root.root.findAll(node => node.props.accessibilityLabel === '查看工具 first_tool 详情' && typeof node.props.onPress === 'function')[0];
  await act(async () => detailsButton.props.onPress());
  const details = () => root.root.findAllByType(ScrollView).filter(node => node.props.accessibilityLabel === '工具 first_tool 输入输出');
  expect(details()).toHaveLength(1);
  const mountedPanel = details()[0];
  mockActiveTurn = {...mockActiveTurn, segmentId: 'segment-three', text: 'different live text', toolCalls: [tool, {id: 'third-tool', name: 'not_in_page', status: 'executing'}]};
  await act(async () => root.update(<WorkspaceShell {...props} />));
  expect(keys()).toEqual(['real-ui-one', 'real-ui-two']);
  expect(details()[0]).toBe(mountedPanel);
  const desktopToolOutput = 'api_key=Desktop rendered tool output\nE:/Desktop/result.txt';
  mockWorkspaceMessages = [{...mockWorkspaceMessages[0], payload: {...payload, toolCalls: [{...tool, status: 'finished', result: desktopToolOutput}]}}, mockWorkspaceMessages[1]];
  mockActiveTurn = {...mockActiveTurn, terminal: true, historyLoaded: true};
  await act(async () => root.update(<WorkspaceShell {...props} />));
  expect(keys()).toEqual(['real-ui-one', 'real-ui-two']);
  expect(details()[0]).toBe(mountedPanel);
  expect(root.root.findAllByType(Text).some(node => node.props.children === desktopToolOutput)).toBe(true);
  expect(root.root.findAllByType(Text).some(node => node.props.children === '[已隐藏敏感内容]')).toBe(false);
  await scrollFixtureChat(root);
  const dock = root.root.findAll(node => node.props.accessibilityLabel === '消息导航居中区域')[0];
  expect(StyleSheet.flatten(dock.props.style)).toMatchObject({top: 0, bottom: 0, justifyContent: 'center'});
  mockWorkspaceMessages = [mockWorkspaceMessages[1]];
  await act(async () => root.update(<WorkspaceShell {...props} />));
  expect(keys()).toEqual(['real-ui-two']);
  expect(details()).toHaveLength(0);
  await act(async () => root.unmount());
});


test('expanding a real earlier tool leaves every later loaded message mounted and ordered', async () => {
  openConfigSession();
  const props = workspaceProps();
  const payload = {content: '', reasoningContent: '', timestamp: '', completedTimestamp: '', toolCalls: [{id: 'earlier-tool', name: 'earlier_tool', status: 'finished', arguments: {items: Array.from({length: 60}, (_, index) => ({text: `safe input ${index}`}))}, result: {text: 'safe output'}}]};
  mockWorkspaceMessages = [
    {messageId: 'first', uiMessageId: 'first', role: 'assistant', order: 0, payload},
    ...Array.from({length: 60}, (_, index) => ({messageId: `later-${index}`, uiMessageId: `later-${index}`, role: index % 2 ? 'user' : 'assistant', order: index + 1, payload: {...payload, content: `later fixture ${index}`, toolCalls: []}})),
  ];
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  const tail = () => root.root.findAll(node => node.props.testID === 'message-row-later-59' && node.props.onLayout)[0];
  const mountedTail = tail();
  await openWork(root);
  const toggle = () => root.root.findAll(node => node.props.accessibilityLabel === '查看工具 earlier_tool 详情' && node.props.onPress)[0];
  await act(async () => toggle().props.onPress());
  expect(tail()).toBe(mountedTail);
  expect(visualMessages(root).map((row: any) => row.uiMessageId)).toEqual(['first', ...Array.from({length: 60}, (_, index) => `later-${index}`)]);
  const inner = root.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === '工具 earlier_tool 输入输出')!;
  expect(StyleSheet.flatten(inner.props.style)).toMatchObject({height: 184, flexGrow: 0});
  expect(inner.findAllByType(Text).some(node => typeof node.props.children === 'string' && node.props.children.includes('safe output'))).toBe(true);
  expect(inner.props.onContentSizeChange).toBeUndefined(); // Inner tool scroll cannot resize/control the transcript.
  const outer = () => root.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === '聊天消息列表')!;
  expect(outer().props.scrollEnabled).toBe(true);
  expect(outer().props.scrollsChildToFocus).toBe(false);
  expect(inner.props).toMatchObject({nestedScrollEnabled: false, overScrollMode: 'never', bounces: false, scrollsChildToFocus: false});
  expect(inner.findAllByType(Text).some(node => node.props.selectable)).toBe(true);
  await act(async () => inner.props.onTouchStart());
  expect(outer().props.scrollEnabled).toBe(false);
  await act(async () => inner.props.onTouchEnd());
  expect(outer().props.scrollEnabled).toBe(true);
  await act(async () => toggle().props.onPress());
  expect(tail()).toBe(mountedTail);
  expect(root.root.findAllByType(ScrollView).some(node => node.props.accessibilityLabel === '工具 earlier_tool 输入输出')).toBe(false);
  await act(async () => root.unmount());
});


test('renders one theme-consistent right navigation rail and resends only the final visible user message', async () => {
  openConfigSession();
  mockWorkspaceMessages = [{
    messageId: 'user-final-fixture', uiMessageId: 'user-final-fixture', role: 'user', order: 1,
    payload: {content: 'send again', reasoningContent: '', summary: '', summaryPrefix: '', timestamp: '', completedTimestamp: '', aiName: '', voiceName: '', status: '', toolCalls: []},
  }];
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />); });
  await enterFixtureChat(root);
  await scrollFixtureChat(root);
  for (const label of ['跳到顶部', '上一条消息', '下一条消息', '跳到底部']) {
    expect(root.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')).toHaveLength(1);
  }
  await selectMessage(root, 'user-final-fixture');
  const resend = root.root.findAll(node => node.props.accessibilityLabel === '重发送' && typeof node.props.onPress === 'function');
  expect(resend).toHaveLength(1);
  await act(async () => resend[0].props.onPress());
  expect(mockResendLastUser).toHaveBeenCalledWith('user-final-fixture');
  await act(async () => root.unmount());
});

test('keeps trigger-ratio edit drafts and validates only when saving, and labels empty voice as disabled', async () => {
  openConfigSession();
  const props = configFixture();
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置')[0].props.onPress());
  await act(async () => button(root, '上下文').props.onPress());
  const ratio = () => root.root.findAllByType(TextInput).find(node => node.props.accessibilityLabel === '压缩触发比例')!;
  await act(async () => ratio().props.onChangeText('0.'));
  expect(ratio().props.value).toBe('0.');
  await act(async () => ratio().props.onChangeText('.'));
  expect(ratio().props.value).toBe('.');
  await act(async () => button(root, '保存').props.onPress());
  expect(props.tracked.mock.calls.some(([, method]) => method === 'conversation.config.patch')).toBe(false);
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '语音配置')[0].props.onPress());
  expect(root.root.findAllByType(Text).some(node => node.props.children === '关闭')).toBe(true);
  await act(async () => root.unmount());
});

test('work message long press forks its original ID and normal messages have no fold button', async () => {
 openConfigSession();
 const props = workspaceProps();
 const payload = {content: '', reasoningContent: '', timestamp: '', completedTimestamp: '', toolCalls: []};
 mockWorkspaceMessages = [
  {messageId: 'user', uiMessageId: 'original-user-id', role: 'user', order: 1, payload: {...payload, content: 'text before work'}},
  {messageId: 'assistant', uiMessageId: 'original-process-id', role: 'assistant', order: 2, payload: {...payload, content: 'checking file', answerStage: 'process'}},
  {messageId: 'assistant-final', uiMessageId: 'original-final-id', role: 'assistant', order: 3, payload: {...payload, content: 'final answer', answerStage: 'final'}},
 ];
 (props.requestTracked as jest.Mock).mockReturnValue({requestId: 'request-fork-mobile', response: Promise.resolve({ok: true})});
 const originalRequest = props.request;
 props.request = jest.fn(async (id: string, method: string, params: any) => method === 'conversation.request.get'
  ? {requestId: 'request-fork-mobile', terminal: true, event: 'conversation.operation.completed', result: {forkedConversationId: 'forked-mobile-fixture'}}
  : originalRequest(id, method, params)) as RemoteRequest;
 let root!: TestRenderer.ReactTestRenderer;
 try {
  await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
  await enterFixtureChat(root);
  expect(root.root.findAllByType(Text).some(node => node.props.children === 'checking file')).toBe(false);
  expect(root.root.findAll(node => node.props.accessibilityLabel === '折叠消息')).toHaveLength(0);
  expect(JSON.stringify(root.toJSON())).toContain('text before work');
  await openWork(root);
  const original = root.root.findAll(node => node.props.accessibilityLabel === '消息操作 original-process-id' &&
    typeof node.props.onLongPress === 'function')[0];
  await act(async () => original.props.onLongPress());
  await act(async () => button(root, 'Fork会话').props.onPress());
  expect(props.requestTracked).toHaveBeenCalledWith(props.desktop.id, 'conversation.message.fork',
    expect.objectContaining({uiMessageId: 'original-process-id'}), 30000);
 } finally {if (root) await act(async () => root.unmount());}
});

test('a pending tool choice opens independently of the collapsed work and can be postponed', async () => {
  openConfigSession();
  mockWorkspaceMessages = [{messageId: 'choice-x', uiMessageId: 'choice-x', role: 'assistant', order: 1,
    payload: {content: '', reasoningContent: '', toolCalls: [{id: 'choose', name: 'ask_user_choice', status: 'awaiting'}]}}];
  mockPendingChoices = {choose: {conversationId: 'conversation-shell-fixture', requestId: 'active-choice', questions: [
    {question: '继续哪一步？', header: '', options: [{label: '分析', description: ''}]},
  ]}, ignored: {conversationId: 'different-session', questions: [{question: '别的会话', header: '', options: []}]}};
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />);});
    await enterFixtureChat(root);
    expect(root.root.findAllByType(Text).some(node => node.props.children === '需要你的选择')).toBe(true);
    expect(root.root.findAllByType(Text).some(node => node.props.children === '别的会话')).toBe(false);
    expect(root.root.findAll(node => node.props.accessibilityLabel === '查看工具 ask_user_choice 详情')).toHaveLength(0);
    await act(async () => button(root, '稍后').props.onPress());
    expect(root.root.findAllByType(Text).some(node => node.props.children === '需要你的选择')).toBe(false);
    await act(async () => button(root, '回答待确认的问题').props.onPress());
    await act(async () => button(root, '分析').props.onPress());
    await act(async () => button(root, '提交选择').props.onPress());
    expect(mockSubmitChoice).toHaveBeenCalledWith('choose', [{questionIndex: 0, type: 'options', selected: ['分析'], question: '继续哪一步？'}]);
  } finally {if (root) await act(async () => root.unmount());}
});

test('renders tool arguments and MCP text blocks as friendly fields instead of raw JSON', async () => {
  openConfigSession();
  mockWorkspaceMessages = [{
    messageId: 'friendly-tool-message', uiMessageId: 'friendly-tool-message', role: 'assistant', order: 1,
    payload: {content: '', reasoningContent: '', timestamp: '', completedTimestamp: '', toolCalls: [{
      id: 'friendly-tool', name: 'read_file', status: 'finished',
      arguments: {file_path: 'E:/demo.txt', limit: 3, nested: {ok: true}},
      result: [{type: 'text', text: '文件内容\n第二行'}],
    }]},
  }];
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />);});
    await enterFixtureChat(root);
    await openWork(root!);
    await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '查看工具 read_file 详情' && node.props.onPress)[0].props.onPress());
    const detail = root.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === '工具 read_file 输入输出')!;
    const text = detail.findAllByType(Text).map(node => String(node.props.children || '')).join('\n');
    expect(text).toContain('文件：E:/demo.txt');
    expect(text).toContain('limit：3');
    expect(text).toContain('成功：是');
    expect(text).toContain('文件内容\n第二行');
    expect(text).not.toContain('{"file_path"');
  } finally {if (root) await act(async () => root.unmount());}
});

test('vibrates when opened-session handoff and takeover buttons are pressed', async () => {
  const vibrate = jest.spyOn(Vibration, 'vibrate').mockImplementation(() => undefined);
  vibrate.mockClear();
  openConfigSession();
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />);});
    await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '交还 Desktop' && typeof node.props.onPress === 'function')[0].props.onPress());
    expect(vibrate).toHaveBeenCalledTimes(1);
    mockOpenedSessions = [{conversationId: 'conversation-shell-fixture', title: 'Config Fixture', busy: false, controlledByThisDevice: false, mobileControlled: false}];
    await act(async () => root.update(<WorkspaceShell {...workspaceProps()} />));
    await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '接管' && typeof node.props.onPress === 'function')[0].props.onPress());
    expect(vibrate).toHaveBeenCalledTimes(2);
    mockOpenedSessions = [{conversationId: 'conversation-shell-fixture', title: 'Config Fixture', busy: false, controlledByThisDevice: true, mobileControlled: false}];
    await act(async () => {root.update(<WorkspaceShell {...workspaceProps()} />);});
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '关闭会话' && typeof node.props.onPress === 'function')[0].props.onPress());
    expect(vibrate).toHaveBeenCalledTimes(3);
    alert.mockRestore();
  } finally {vibrate.mockRestore(); if (root) await act(async () => root.unmount());}
});

test('message actions vibrate and hide navigation while a message is selected', async () => {
  const vibrate = jest.spyOn(Vibration, 'vibrate').mockImplementation(() => undefined);
  vibrate.mockClear();
  openConfigSession();
  mockWorkspaceMessages = [{messageId: 'vibrate-message', uiMessageId: 'vibrate-message', role: 'assistant', order: 1,
    payload: {content: 'action vibration fixture', reasoningContent: '', toolCalls: [], timestamp: '', completedTimestamp: ''}}];
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />);});
    await enterFixtureChat(root);
    await scrollFixtureChat(root);
    expect(root.root.findAll(node => typeof node.type === 'string' && node.props.accessibilityLabel === '消息导航居中区域')).toHaveLength(1);
    await selectMessage(root, 'vibrate-message');
    expect(root.root.findAll(node => typeof node.type === 'string' && node.props.accessibilityLabel === '消息导航居中区域')).toHaveLength(0);
    const copy = root.root.findAll(node => node.props.accessibilityLabel === '复制消息' && typeof node.props.onPress === 'function')[0];
    expect(copy).toBeDefined();
    await act(async () => copy.props.onPress());
    expect(vibrate).toHaveBeenCalledTimes(1);
  } finally {vibrate.mockRestore(); if (root) await act(async () => root.unmount());}
});

test('shows a fixed-height scrollable safe tool detail panel', async () => {
  openConfigSession();
  mockWorkspaceMessages = [{
    messageId: 'assistant-tool-detail', uiMessageId: 'assistant-tool-detail', role: 'assistant', order: 1,
    payload: {content: '', reasoningContent: '', summary: '', summaryPrefix: '', timestamp: '', completedTimestamp: '', aiName: '', voiceName: '', status: '', toolCalls: [{id: 'safe-tool-detail', name: 'safe_tool', status: 'finished', arguments: {query: 'synthetic'}, result: {value: 'synthetic output'}}]},
  }];
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />); });
  await enterFixtureChat(root);
  await openWork(root!);
    await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '查看工具 safe_tool 详情')[0].props.onPress());
  const details = root.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === '工具 safe_tool 输入输出');
  expect(StyleSheet.flatten(details?.props.style).height).toBe(184);
  expect(root.root.findAllByType(Text).some(node => node.props.children === '输入参数')).toBe(true);
  expect(root.root.findAllByType(Text).some(node => node.props.children === '输出结果')).toBe(true);
  await act(async () => root.unmount());
});

test.each(['[参数已隐藏]', undefined, null, ''])('does not label unavailable tool input as loading when its result is already present: %s', async argumentsValue => {
  openConfigSession();
  mockWorkspaceMessages = [{messageId: 'tool-unavailable', uiMessageId: 'tool-unavailable', role: 'assistant', order: 1,
    payload: {content: '', reasoningContent: '', status: 'tool_call', toolCalls: [{id: 'tool-input', name: 'fixture_tool', status: 'finished', arguments: argumentsValue, result: 'synthetic output'}]}}];
  let root: TestRenderer.ReactTestRenderer | undefined;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />);});
    await enterFixtureChat(root!);
    await openWork(root!);
    await act(async () => root!.root.findAll(node => node.props.accessibilityLabel === '查看工具 fixture_tool 详情' && node.props.onPress)[0].props.onPress());
    const detail = root!.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === '工具 fixture_tool 输入输出')!;
    const displayed = detail.findAllByType(Text).map(node => node.props.children);
    expect(displayed).toContain('当前消息未提供输入参数');
    expect(displayed).toContain('synthetic output');
    expect(displayed).not.toContain('加载中…');
    expect(displayed).not.toContain('执行中…');
  } finally {if (root) await act(async () => root!.unmount());}
});

test('about page lists only the GitHub repositories', async () => {
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<ManagementSettings section="about" desktopId="desktop-about" request={jest.fn() as RemoteRequest} onChanged={jest.fn()} refreshSignal={0} />); });
  const text = root.root.findAllByType(Text).map(node => Array.isArray(node.props.children) ? node.props.children.join('') : String(node.props.children || ''));
  expect(text).toContain('GitHub');
  expect(text).toContain('Anywhere Desktop');
  expect(text).toContain('Anywhere Mobile');
  expect(text.join(' ')).not.toContain('安全的 Desktop 伴侣');
  expect(root.root.findAll(node => node.props.accessibilityLabel === '打开 Anywhere Desktop GitHub' && typeof node.props.onPress === 'function')).toHaveLength(1);
  expect(root.root.findAll(node => node.props.accessibilityLabel === '打开 Anywhere Mobile GitHub' && typeof node.props.onPress === 'function')).toHaveLength(1);
  await act(async () => root.unmount());
});


test('offers a close action only for a session controlled by this Mobile device', async () => {
  mockOpenedSessions = [{
    conversationId: 'conversation-close-shell-fixture-0001', title: 'Closable Fixture',
    visible: false, busy: false, mobileControlled: true, controlledByThisDevice: true,
    hidden: true, hasDesktopObserver: false,
  }];
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />); });
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '打开侧边栏')[0].props.onPress());
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '已打开会话')[0].props.onPress());
  const close = root.root.findAll(node =>
    node.props.accessibilityLabel === '关闭会话' &&
    typeof node.props.onPress === 'function',
  );
  const handoff = root.root.findAll(node =>
    node.props.accessibilityLabel === '交还 Desktop' &&
    typeof node.props.onPress === 'function',
  );
  expect(close).toHaveLength(1);
  expect(handoff).toHaveLength(1);
  expect(close[0].parent?.props.style).toBe(handoff[0].parent?.props.style);
  expect(StyleSheet.flatten(close[0].parent?.props.style).borderWidth).toBe(1);
  await act(async () => root.unmount());
});


test.each([
  ['this_device', '手机控制中，交还 Desktop', true],
  ['unknown', '控制权待确认', true],
  ['desktop', 'Desktop 控制中，接管会话', false],
  ['other_device', '其他手机控制中，接管会话', false],
  ['none', '未接管，接管会话', false],
])('shows title control for %s and hides the composer when observing', async (owner, label, showComposer) => {
  openConfigSession(); mockControlOwner = owner; mockCanWrite = false;
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />);});
    await enterFixtureChat(root);
    expect(root.root.findAllByType(Text).some(node => node.props.children === '桌面端控制中')).toBe(false);
    const composer = root.root.findAllByType(TextInput).find(node => node.props.placeholder === '输入消息与 AI 聊天');
    if (showComposer) expect(composer?.props.editable).toBe(true);
    else expect(composer).toBeUndefined();
    const labels = ['选择模型', '思维深度', '语音配置', '切换语音', '发送'];
    for (const name of labels) {
      expect(root.root.findAll(node => node.props.accessibilityLabel === name).length > 0).toBe(showComposer);
    }
    expect(root.root.findAll(node => node.props.accessibilityLabel === label && node.props.onPress)[0]?.props.disabled).toBe(owner === 'unknown');
  } finally {if (root) await act(async () => root.unmount());}
});


test('hands a running conversation back without stopping generation or replacing its draft', async () => {
  openConfigSession();
  mockActiveTurn = {conversationId: 'conversation-shell-fixture', requestId: 'running-transfer-fixture', terminal: false};
  const original = mockActiveTurn, props = workspaceProps(); let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
  await enterFixtureChat(root);
  const input = root.root.findAllByType(TextInput).find(node => node.props.placeholder === '输入消息与 AI 聊天')!;
  await act(async () => input.props.onChangeText('unsent draft'));
  await confirmFixtureControl(root, '手机控制中，交还 Desktop');
  expect(mockHandoffConversation).toHaveBeenCalledWith('conversation-shell-fixture');
  expect(mockCancel).not.toHaveBeenCalled(); expect(mockActiveTurn).toBe(original);
  const chatList = root.root.findByType(ConversationMessageList);
  const composer = () => root.root.findAllByType(TextInput).find(node => node.props.placeholder === '输入消息与 AI 聊天');
  try {
    mockControlOwner = 'desktop'; mockCanWrite = false;
    await act(async () => root.update(<WorkspaceShell {...props} />));
    expect(composer()).toBeUndefined();
    expect(root.root.findAll(node => node.props.accessibilityLabel === '停止')).toHaveLength(0);
    expect(root.root.findByType(ConversationMessageList)).toBe(chatList);
    await confirmFixtureControl(root, 'Desktop 控制中，接管会话');
    expect(mockTakeoverConversation).toHaveBeenCalledWith('conversation-shell-fixture');
    mockControlOwner = 'this_device'; mockCanWrite = true;
    await act(async () => root.update(<WorkspaceShell {...props} />));
    expect(composer()?.props.value).toBe('unsent draft');
    expect(composer()?.props.editable).toBe(true);
    expect(root.root.findByType(ConversationMessageList)).toBe(chatList);
    expect(mockCancel).not.toHaveBeenCalled();
  } finally {await act(async () => root.unmount());}
});

test('asks Desktop to arbitrate takeover even when Mobile still caches an old busy turn', async () => {
  openConfigSession();
  mockOpenedSessions = [{conversationId: 'conversation-shell-fixture', title: 'Config Fixture', busy: true, mobileControlled: false, controlledByThisDevice: false}];
  mockActiveTurn = {conversationId: 'conversation-shell-fixture', requestId: 'old-stale-request', terminal: false};
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />);});
  await enterFixtureChat(root);
  await confirmFixtureControl(root, 'Desktop 控制中，接管会话');
  expect(mockTakeoverConversation).toHaveBeenCalledWith('conversation-shell-fixture');
  expect(root.root.findAllByType(Text).some(node => node.props.children === '当前会话仍在处理，待本轮结束后可接管。')).toBe(false);
  await act(async () => root.unmount());
});


test('opens an opened Desktop session without automatically taking it over', async () => {
  mockOpenedSessions = [{
    conversationId: 'conversation-opened-shell-fixture-0001',
    title: 'Opened Fixture',
    visible: true,
    busy: false,
    mobileControlled: false,
    controlledByThisDevice: false,
    hidden: false,
    hasDesktopObserver: false,
  }];
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />); });
  await act(async () => {
    root.root.findAll(node => node.props.accessibilityLabel === '打开侧边栏')[0].props.onPress();
  });
  await act(async () => {
    root.root.findAll(node => node.props.accessibilityLabel === '已打开会话')[0].props.onPress();
  });
  await act(async () => {
    root.root.findAll(node => node.props.accessibilityLabel === '打开会话 Opened Fixture')[0].props.onPress();
  });
  expect(mockSelectConversation).toHaveBeenCalledWith(
    'conversation-opened-shell-fixture-0001',
    'Opened Fixture',
    'opened',
  );
  expect(mockTakeoverConversation).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});




test('does not reserve a content bubble for reasoning or tool-only assistant messages', () => {
  const toolOnly = {
    role: 'assistant',
    payload: {content: '<audio src="file:///C:/fixture.mp3"></audio>', reasoningContent: '', toolCalls: [{id: 'tool-fixture', name: 'read_file'}]},
  } as any;
  const reasoningAndTool = {
    role: 'assistant',
    payload: {content: '', reasoningContent: 'synthetic reasoning', toolCalls: [{id: 'tool-fixture', name: 'read_file'}]},
  } as any;
  expect(shouldRenderMessage(toolOnly)).toBe(true);
  expect(hasMessageBubble(toolOnly)).toBe(false);
  expect(shouldRenderMessage(reasoningAndTool)).toBe(true);
  expect(hasMessageBubble(reasoningAndTool)).toBe(false);
});

test('shows the Desktop timestamp for a tool-only assistant message without a content bubble', async () => {
  mockOpenedSessions = [{
    conversationId: 'conversation-tool-time-fixture-0001',
    title: 'Tool Time Fixture',
    visible: true,
    busy: false,
    mobileControlled: false,
    controlledByThisDevice: false,
    hidden: false,
    hasDesktopObserver: false,
  }];
  mockWorkspaceMessages = [{
    uiMessageId: 'assistant-tool-time-fixture',
    messageId: 'assistant-tool-time-fixture',
    role: 'assistant',
    order: 1,
    payload: {
      content: '',
      reasoningContent: '',
      timestamp: '',
      completedTimestamp: '2026-10-20 12:34:00',
      toolCalls: [{id: 'tool-time-fixture', name: 'read_file', status: 'finished'}],
    },
  }];
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />); });
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '打开侧边栏')[0].props.onPress());
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '已打开会话')[0].props.onPress());
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '打开会话 Tool Time Fixture')[0].props.onPress());
  await openWork(root);
  expect(root.root.findAllByType(View).filter(node => String(node.props.testID || '').startsWith('message-bubble-'))).toHaveLength(0);
  const time = root.root.findAll(node => node.props.accessibilityLabel === 'AI 回复时间');
  expect(time.length).toBeGreaterThan(0);
  expect(time.some(node => (Array.isArray(node.props.children) ? node.props.children.join('') : String(node.props.children)).match(/2026\/10\/20\s+12:34/))).toBe(true);
  expect(root.root.findAllByType(Text).some(node => (Array.isArray(node.props.children) ? node.props.children.join('') : String(node.props.children)) === '调用 read_file')).toBe(true);
  await act(async () => root.unmount());
});


function configFixture(busy = false, contextSource = 'api') {
  const config = {model: 'fixture|model', reasoningEffort: 'default', voice: '', mcpServerIds: [], skillIds: [], systemPrompt: '', compact: {autoCompactEnabled: true, contextLength: 32768, contextLengthSource: 'default', triggerRatio: 0.9, keepRecentRounds: 3, compactPrompt: ''}};
  let lastMethod = '';
  const base = workspaceProps();
  const tracked = jest.fn((_id: string, method: string, _params?: Record<string, unknown>, _timeout?: number) => {
    lastMethod = method;
    return {requestId: 'request-ui-config-fixture', response: Promise.resolve({ok: true})};
  });
  const request = jest.fn(async (id, method, params) => {
    if (method === 'conversation.request.get') return {
      terminal: true, event: 'conversation.config.result',
      result: {busy, contextUsage: {status: 'ready', estimated: true, systemTokens: 100, conversationTokens: 300, toolTokens: 50, updatedAt: 1234}, config: lastMethod === 'conversation.context.refresh' ? {...config, compact: {...config.compact, contextLength: 131072, contextLengthSource: contextSource}} : config, options: {models: [{value: 'fixture|model', label: 'Fixture'}], mcpServers: [], skills: [], reasoningEfforts: [], voices: []}},
    };
    return base.request(id, method, params);
  });
  return {...base, request: request as RemoteRequest, requestTracked: tracked as RemoteTrackedRequest, tracked};
}

async function enterFixtureChat(root: TestRenderer.ReactTestRenderer) {
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '打开侧边栏')[0].props.onPress());
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '已打开会话')[0].props.onPress());
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '打开会话 Config Fixture')[0].props.onPress());
}

function openConfigSession() {
  mockOpenedSessions = [{conversationId: 'conversation-shell-fixture', title: 'Config Fixture', busy: false, controlledByThisDevice: true, mobileControlled: true}];
}

test('long pressing a sidebar row opens the target conversation menu, not a name-only alert', async () => {
  mockCatalog = [{conversationId: 'target-not-current-fixture', title: '长按目标完整名称', readable: true, createdAt: '', project: null}];
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />);});
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '打开侧边栏' && node.props.onPress)[0].props.onPress());
  await act(async () => button(root, '未分组').props.onPress());
  const row = root.root.findAll(node => node.props.accessibilityLabel === '长按目标完整名称' && node.props.onLongPress)[0];
  await act(async () => row.props.onLongPress());
  const {ConversationMenu} = require('../src/components/ConversationMenu');
  expect(root.root.findByType(ConversationMenu).props.conversation.conversationId).toBe('target-not-current-fixture');
  expect(root.root.findAll(node => node.props.accessibilityLabel === '删除会话').length).toBeGreaterThan(0);
  await act(async () => root.unmount());
});

test('session MCP settings search finds builtin services with the Chinese 内置 alias', async () => {
 openConfigSession(); const props = configFixture(); const mockedRequest = props.request as jest.Mock; const base = mockedRequest.getMockImplementation()!;
 mockedRequest.mockImplementation(async (id: string, method: string, params?: Record<string, unknown>) => {
  const value = await base(id, method, params) as any;
  if (method === 'conversation.request.get') value.result.options.mcpServers = [{id: 'public-tools-fixture', name: '工具集', transport: 'builtin', tags: [], preset: false}, {id: 'http-tools-fixture', name: '远程工具', transport: 'sse', tags: [], preset: false}];
  return value;
 });
 let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);}); await enterFixtureChat(root);
 await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置' && node.props.onPress)[0].props.onPress());
 await act(async () => button(root, 'MCP').props.onPress());
 const search = root.root.findAllByType(TextInput).find(node => node.props.accessibilityLabel === '搜索会话 MCP')!;
 await act(async () => search.props.onChangeText('内置'));
 expect(root.root.findAll(node => node.props.accessibilityLabel === '选择会话 MCP 工具集').length).toBeGreaterThan(0);
 expect(root.root.findAll(node => node.props.accessibilityLabel === '选择会话 MCP 远程工具')).toHaveLength(0);
 await act(async () => root.unmount());
});


test('cached session options refresh without overwriting a prompt edited during validation', async () => {
  openConfigSession(); const props = configFixture();
  let root: TestRenderer.ReactTestRenderer | undefined;
  let release: (() => void) | undefined;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
    await enterFixtureChat(root!);
    const open = () => root!.root.findAll(node => node.props.accessibilityLabel === '会话设置' && node.props.onPress)[0].props.onPress();
    await act(async () => open());
    await act(async () => root!.root.findAll(node => node.props.accessibilityLabel === '会话设置完成' && node.props.onPress)[0].props.onPress());
    const mocked = props.request as jest.Mock, base = mocked.getMockImplementation()!;
    const gate = new Promise<void>(resolve => {release = resolve;});
    mocked.mockImplementation(async (id: string, method: string, params?: Record<string, unknown>) => {
      if (method === 'conversation.request.get') {
        await gate;
        const value = await base(id, method, params);
        value.result.config = {...value.result.config, systemPrompt: 'Server changed'};
        value.result.options.mcpServers = [{id: 'new-choice', name: '新增内置工具', transport: 'builtin', tags: [], preset: false}];
        return value;
      }
      return base(id, method, params);
    });
    await act(async () => {open();});
    const prompt = () => root!.root.findAllByType(TextInput).find(node => node.props.placeholder === '输入本次会话的系统提示词')!;
    expect(prompt().props.value).toBe(''); // restored before background result
    await act(async () => prompt().props.onChangeText('Local unsaved draft'));
    await act(async () => {release!(); await gate;});
    expect(prompt().props.value).toBe('Local unsaved draft');
    await act(async () => button(root!, 'MCP').props.onPress());
    expect(root!.root.findAll(node => node.props.accessibilityLabel === '选择会话 MCP 新增内置工具').length).toBeGreaterThan(0);
    expect(props.tracked.mock.calls.filter(([, method]) => method === 'conversation.config.patch')).toHaveLength(0);
  } finally {
    if (release) await act(async () => {release!();});
    if (root) await act(async () => root!.unmount());
  }
});

test('context settings render the Desktop usage summary above the controls', async () => {
  openConfigSession();
  const props = configFixture();
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
  await enterFixtureChat(root);
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置' && node.props.onPress)[0].props.onPress());
  await act(async () => button(root, '上下文').props.onPress());
  const {ContextUsageBar} = require('../src/components/ContextUsageBar');
  expect(root.root.findByType(ContextUsageBar).props.usage).toMatchObject({systemTokens: 100, conversationTokens: 300, toolTokens: 50});
  expect(root.root.findByType(ContextUsageBar).props.capacity).toBe(32768);
  await act(async () => root.unmount());
});


test.each([false, true])('context refresh stays read-only during busy=%s and preserves unsaved settings', async busy => {
  jest.useFakeTimers();
  openConfigSession();
  mockCanWrite = false;
  mockControlOwner = 'desktop';
  mockOpenedSessions[0].busy = busy;
  const props = configFixture(busy);
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
    await enterFixtureChat(root);
    await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置' && node.props.onPress)[0].props.onPress());
    await act(async () => button(root, '上下文').props.onPress());
    const before = props.tracked.mock.calls.length;
    const {ContextUsageBar} = require('../src/components/ContextUsageBar');
    await act(async () => {jest.advanceTimersByTime(2000);});
    expect(props.tracked.mock.calls.length).toBe(before + 1);
    expect(props.tracked.mock.calls.every(call => call[1] === 'conversation.config.get')).toBe(true);
    expect(root.root.findByType(ContextUsageBar).props.usage.conversationTokens).toBe(300);
    expect(mockTakeoverConversation).not.toHaveBeenCalled();
    await act(async () => button(root, 'MCP').props.onPress());
    const stopped = props.tracked.mock.calls.length;
    await act(async () => {jest.advanceTimersByTime(10000);});
    expect(props.tracked.mock.calls.length).toBe(stopped);
  } finally {
    if (root) await act(async () => root.unmount());
    jest.useRealTimers();
  }
});

test('context polling never replaces a dirty capacity, ratio or system-prompt draft', async () => {
  jest.useFakeTimers();
  openConfigSession();
  const props = configFixture();
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {root = TestRenderer.create(<WorkspaceShell {...props} />);});
    await enterFixtureChat(root);
    await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置' && node.props.onPress)[0].props.onPress());
    const prompt = () => root.root.findAllByType(TextInput).find(node => node.props.placeholder === '输入本次会话的系统提示词')!;
    await act(async () => prompt().props.onChangeText('unsaved prompt'));
    await act(async () => button(root, '上下文').props.onPress());
    const input = (label: string) => root.root.findAllByType(TextInput).find(node => node.props.accessibilityLabel === label)!;
    await act(async () => input('会话上下文长度').props.onChangeText('65536'));
    await act(async () => input('压缩触发比例').props.onChangeText('0.8'));
    await act(async () => {jest.advanceTimersByTime(2000);});
    expect(input('会话上下文长度').props.value).toBe('65536');
    expect(input('压缩触发比例').props.value).toBe('0.8');
    await act(async () => button(root, '系统提示词').props.onPress());
    expect(prompt().props.value).toBe('unsaved prompt');
  } finally {
    if (root) await act(async () => root.unmount());
    jest.useRealTimers();
  }
});


test('saves a manually edited context length and fetches context using the Desktop command', async () => {
  openConfigSession();
  const props = configFixture();
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置')[0].props.onPress());
  await act(async () => button(root, '上下文').props.onPress());
  const input = () => root.root.findAllByType(TextInput).find(node => node.props.accessibilityLabel === '会话上下文长度')!;
  expect(input().props.value).toBe('32768');
  await act(async () => input().props.onChangeText('65536'));
  await act(async () => button(root, '保存').props.onPress());
  expect(props.tracked).toHaveBeenCalledWith(expect.any(String), 'conversation.config.patch', expect.objectContaining({patch: expect.objectContaining({compact: expect.objectContaining({contextLength: 65536})})}), 30_000);
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置')[0].props.onPress());
  await act(async () => button(root, '上下文').props.onPress());
  await act(async () => button(root, '一键获取上下文长度').props.onPress());
  expect(input().props.value).toBe('131072');
  expect(props.tracked).toHaveBeenCalledWith(expect.any(String), 'conversation.context.refresh', {conversationId: 'conversation-shell-fixture'}, 30_000);
  await act(async () => root.unmount());
});

test.each(['完成', '保存'])('%s saves changes from all session tabs in one equivalent patch', async action => {
  openConfigSession();
  const props = configFixture();
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置')[0].props.onPress());
  const prompt = root.root.findAllByType(TextInput).find(node => node.props.placeholder === '输入本次会话的系统提示词')!;
  await act(async () => prompt.props.onChangeText('saved across tabs'));
  await act(async () => button(root, '上下文').props.onPress());
  const input = root.root.findAllByType(TextInput).find(node => node.props.accessibilityLabel === '会话上下文长度')!;
  await act(async () => input.props.onChangeText('65536'));
  // Save while a different tab is active; hidden drafts must not disappear.
  await act(async () => button(root, 'Skill').props.onPress());
  const submit = action === '完成'
    ? root.root.findAll(node => node.props.accessibilityLabel === '会话设置完成' && node.props.onPress)[0]
    : button(root, '保存');
  await act(async () => { const first = submit.props.onPress(); const second = submit.props.onPress(); await first; await second; });
  const writes = props.tracked.mock.calls.filter(([, method]) => method === 'conversation.config.patch');
  expect(writes).toHaveLength(1);
  expect(writes[0][2]).toEqual({conversationId: 'conversation-shell-fixture', patch: {systemPrompt: 'saved across tabs', compact: {contextLength: 65536}}});
  await act(async () => root.unmount());
});

test('save failure keeps the draft and reports the error inside the session sheet', async () => {
  openConfigSession();
  const props = configFixture();
  const base = props.tracked.getMockImplementation()!;
  props.tracked.mockImplementation((id, method) => method === 'conversation.config.patch'
    ? {requestId: 'failed-save', response: Promise.reject(Object.assign(new Error('remote_conversation_busy'), {code: 'remote_conversation_busy'}))}
    : base(id, method));
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置')[0].props.onPress());
  const prompt = () => root.root.findAllByType(TextInput).find(node => node.props.placeholder === '输入本次会话的系统提示词')!;
  await act(async () => prompt().props.onChangeText('keep draft'));
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置完成' && node.props.onPress)[0].props.onPress());
  expect(prompt().props.value).toBe('keep draft');
  const status = root.root.findAll(node => node.props.accessibilityLabel === '会话设置操作结果')[0];
  expect(status.props.children).toContain('普通配置可在生成中保存');
  await act(async () => root.unmount());
});

test.each(['remote_context_lookup_timeout', 'remote_context_model_not_found', 'remote_context_network_unavailable'])('context failure %s is visible and preserves manual length', async code => {
  openConfigSession();
  const props = configFixture();
  const base = props.tracked.getMockImplementation()!;
  props.tracked.mockImplementation((id, method) => method === 'conversation.context.refresh'
    ? {requestId: 'failed-context', response: Promise.reject(Object.assign(new Error(code), {code}))}
    : base(id, method));
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置')[0].props.onPress());
  await act(async () => button(root, '上下文').props.onPress());
  const input = () => root.root.findAllByType(TextInput).find(node => node.props.accessibilityLabel === '会话上下文长度')!;
  await act(async () => input().props.onChangeText('65536'));
  await act(async () => button(root, '一键获取上下文长度').props.onPress());
  expect(input().props.value).toBe('65536');
  const status = root.root.findAll(node => node.props.accessibilityLabel === '会话设置操作结果')[0];
  expect(status.props.children).toContain('已保留原值');
  expect(status.props.children).not.toContain('remote_');
  await act(async () => button(root, '保存').props.onPress());
  expect(props.tracked.mock.calls.find(([, method]) => method === 'conversation.config.patch')?.[2]).toMatchObject({patch: {compact: {contextLength: 65536}}});
  await act(async () => root.unmount());
});

test('successful context lookup preserves other unsaved tabs and API source is not turned into manual on save', async () => {
  openConfigSession();
  const props = configFixture();
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置')[0].props.onPress());
  await act(async () => root.root.findAllByType(TextInput).find(node => node.props.placeholder === '输入本次会话的系统提示词')!.props.onChangeText('keep other draft'));
  await act(async () => button(root, '上下文').props.onPress());
  await act(async () => root.root.findAllByType(TextInput).find(node => node.props.accessibilityLabel === '压缩触发比例')!.props.onChangeText('0.8'));
  await act(async () => button(root, '一键获取上下文长度').props.onPress());
  expect(root.root.findAllByType(TextInput).find(node => node.props.accessibilityLabel === '会话上下文长度')!.props.value).toBe('131072');
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置完成' && node.props.onPress)[0].props.onPress());
  const patch = props.tracked.mock.calls.find(([, method]) => method === 'conversation.config.patch')?.[2];
  expect(patch).toEqual({conversationId: 'conversation-shell-fixture', patch: {systemPrompt: 'keep other draft', compact: {triggerRatio: 0.8}}});
  await act(async () => root.unmount());
});


test('does not patch unchanged settings and names the read-only header action close', async () => {
  openConfigSession();
  const props = configFixture();
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置')[0].props.onPress());
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置完成' && node.props.onPress)[0].props.onPress());
  expect(props.tracked.mock.calls.filter(([, method]) => method === 'conversation.config.patch')).toHaveLength(0);
  await act(async () => root.unmount());
  mockOpenedSessions = mockOpenedSessions.map(item => ({...item, controlledByThisDevice: false, mobileControlled: false}));
  const readOnly = configFixture(true);
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...readOnly} />); });
  await enterFixtureChat(root);
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置')[0].props.onPress());
  expect(root.root.findAll(node => node.props.accessibilityLabel === '会话设置关闭' && node.props.onPress)).toHaveLength(1);
  await act(async () => root.unmount());
});

test('rejects a default fallback response without replacing a manually entered length', async () => {
  openConfigSession();
  const props = configFixture(false, 'default');
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置')[0].props.onPress());
  await act(async () => button(root, '上下文').props.onPress());
  const input = () => root.root.findAllByType(TextInput).find(node => node.props.accessibilityLabel === '会话上下文长度')!;
  await act(async () => input().props.onChangeText('65536'));
  await act(async () => button(root, '一键获取上下文长度').props.onPress());
  expect(input().props.value).toBe('65536');
  expect(root.root.findAll(node => node.props.accessibilityLabel === '会话设置操作结果')[0].props.children).toContain('未返回有效的 API');
  await act(async () => root.unmount());
});


test('keeps session inputs inside a keyboard-avoiding scrollable sheet and reveals focus', async () => {
  openConfigSession();
  const props = configFixture();
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置')[0].props.onPress());
  const panel = root.root.findAll(node => node.props.accessibilityLabel === '键盘避让面板 会话设置' && node.props.behavior)[0];
  expect(panel.props.behavior).toMatch(/height|padding/);
  const prompt = root.root.findAllByType(TextInput).find(node => node.props.placeholder === '输入本次会话的系统提示词')!;
  expect(typeof prompt.props.onFocus).toBe('function');
  await act(async () => { prompt.props.onFocus({nativeEvent: {target: 101}}); await new Promise<void>(resolve => setTimeout(resolve, 150)); });
  for (const tab of ['MCP', 'Skill']) {
    await act(async () => button(root, tab).props.onPress());
    const search = root.root.findAllByType(TextInput).find(node => node.props.accessibilityLabel === `搜索会话 ${tab}`)!;
    expect(typeof search.props.onFocus).toBe('function');
    await act(async () => { search.props.onFocus({nativeEvent: {target: 102}}); await new Promise<void>(resolve => setTimeout(resolve, 150)); });
  }
  await act(async () => root.unmount());
});


test('allows model configuration while generating without changing the current request', async () => {
  openConfigSession();
  const props = configFixture(true);
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  await act(async () => {
    root.root.findAll(node => node.props.accessibilityLabel === '选择模型')[0].props.onPress();
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  });
  expect(props.tracked).toHaveBeenCalledWith(expect.any(String), 'conversation.config.get', {conversationId: 'conversation-shell-fixture'}, 30_000);
  const modelRows = root.root.findAll(node => node.props.disabled === false && typeof node.props.onPress === 'function' && node.findAll(child => child.props.children === 'Fixture').length > 0);
  expect(modelRows.length).toBeGreaterThan(0);
  expect(root.root.findAllByType(Text).some(node => String(node.props.children).includes('下一轮发送时生效'))).toBe(false);
  await act(async () => modelRows[0].props.onPress());
  expect(props.tracked.mock.calls.some(([, method]) => method === 'conversation.config.patch')).toBe(true);
  await act(async () => root.unmount());
});

test('saving session prompt while generating keeps current turn and composer intact', async () => {
  openConfigSession();
  mockActiveTurn = {requestId: 'active-generation', conversationId: 'conversation-shell-fixture', text: 'current reply', terminal: false};
  const turn = mockActiveTurn;
  const props = configFixture(true);
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '会话设置')[0].props.onPress());
  const input = root.root.findAllByType(TextInput).find(node => node.props.placeholder === '输入本次会话的系统提示词')!;
  expect(input.props.editable).toBe(true);
  await act(async () => input.props.onChangeText('next request prompt'));
  await act(async () => button(root, '保存').props.onPress());
  expect(props.tracked.mock.calls.some(([, method]) => method === 'conversation.config.patch')).toBe(true);
  expect(mockActiveTurn).toBe(turn);
  expect(mockActiveTurn.terminal).toBe(false);
  await act(async () => root.unmount());
});


test('forces reconnect from the workspace refresh button while offline', async () => {
  const onReconnect = jest.fn(async () => undefined);
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} onReconnect={onReconnect} desktop={{...workspaceProps().desktop, status: '离线'}} />); });
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '刷新' && node.props.onPress)[0].props.onPress());
  expect(onReconnect).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});


test('retains chat and an editable draft during a silent transport reconnect', async () => {
  openConfigSession();
  const props = workspaceProps();
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...props} />); });
  await enterFixtureChat(root);
  const composer = () => root.root.findAllByType(TextInput).find(node => node.props.placeholder === '输入消息与 AI 聊天')!;
  await act(async () => composer().props.onChangeText('unsent fixture draft'));
  await act(async () => root.update(<WorkspaceShell {...props} desktop={{...props.desktop, status: '离线', detail: '正在恢复连接…'}} />));
  expect(composer().props.value).toBe('unsent fixture draft');
  expect(composer().props.editable).toBe(true);
  expect(JSON.stringify(root.toJSON())).not.toMatch(/正在恢复连接|网络连接已断开/);
  await act(async () => root.unmount());
});


test('shows the resolved Agent identity separately from the conversation model', async () => {
  mockOpenedSessions = [{
    conversationId: 'conversation-identity-fixture-0001',
    title: 'Identity Fixture',
    visible: true,
    busy: false,
    mobileControlled: false,
    controlledByThisDevice: false,
    hidden: false,
    hasDesktopObserver: false,
  }];
  mockConversationAssistant = {code: '', name: 'Zero', avatarUrl: ''};
  mockConversationModel = 'CPA | deepseek-v4.1-flash';
  mockWorkspaceMessages = [{
    uiMessageId: 'assistant-identity-fixture',
    messageId: 'assistant-identity-fixture',
    role: 'assistant',
    order: 1,
    payload: {
      content: 'synthetic response',
      aiName: 'CPA | deepseek-v4.1-flash',
      reasoningContent: '',
      timestamp: '2026-10-19T00:00:00.000Z',
      completedTimestamp: '',
      toolCalls: [],
    },
  }];
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<WorkspaceShell {...workspaceProps()} />); });
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '打开侧边栏')[0].props.onPress());
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '已打开会话')[0].props.onPress());
  await act(async () => root.root.findAll(node => node.props.accessibilityLabel === '打开会话 Identity Fixture')[0].props.onPress());
  const labels = root.root.findAllByType(Text).map(node => node.props.children);
  expect(labels).toContain('Zero');
  expect(labels).toContain('CPA | deepseek-v4.1-flash');
  await act(async () => root.unmount());
});

test('opens the assistant router without creation; explicit assistant selection creates; Home does not cancel', async () => {
  mockCreate.mockClear();
  mockCancel.mockClear();
  const home = jest.fn();
  const request = jest.fn(async () => ({
    ok: true,
    profile: { displayName: 'Fixture', avatarUrl: '' },
    configured: true,
    projects: [],
    assistants: [
      {
        code: 'Code',
        name: 'Test Assistant',
        icon: '',
        model: '',
        defaultProjectName: '',
        mcpCount: 0,
        skillCount: 0,
      },
    ],
  }));
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    root = TestRenderer.create(
      <WorkspaceShell
        desktop={
          {
            id: 'desktop-shell-fixture',
            name: 'Fixture Desktop',
            status: '在线',
          } as DesktopRuntime
        }
        request={request as RemoteRequest}
        requestTracked={jest.fn() as RemoteTrackedRequest}
        subscribeEvents={() => () => undefined}
        onHome={home}
      />,
    );
  });
  expect(button(root, 'Test Assistant')).toBeTruthy();
  expect(mockCreate).not.toHaveBeenCalled();
  await act(async () => {
    await button(root, 'Test Assistant').props.onPress();
  });
  expect(mockCreate).toHaveBeenCalledWith('Code', expect.any(Function));
  // Durable admission must not navigate into the still-selected old chat.
  expect(button(root, 'Test Assistant')).toBeTruthy();
  await act(async () => {mockCreate.mock.calls[mockCreate.mock.calls.length - 1][1]?.('conversation-created-shell');});
  await act(async () => {
    root.root
      .findAll(
        node =>
          node.props.accessibilityLabel === 'Home' &&
          typeof node.props.onPress === 'function',
      )[0]
      .props.onPress();
  });
  expect(home).toHaveBeenCalledTimes(1);
  expect(mockCancel).not.toHaveBeenCalled();
  await act(async () => {
    await mockOnCapture?.({
      captureId: 'fixture',
      name: '语音.wav',
      type: 'audio/wav',
      size: 44,
      durationMs: 1000,
    });
  });
  expect(mockSend).toHaveBeenCalledWith('', ['upload-audio-fixture']);
  await act(async () => root.unmount());
});

test('uses the same hash-resolved Agent avatar for new-chat cards and conversation headers', async () => {
  mockConversationAssistant = {code: 'DataAgent', name: '数据头像 Agent', avatarUrl: ''};
  mockWorkspaceMessages = [{
    uiMessageId: 'agent-avatar-message',
    messageId: 'agent-avatar-message',
    role: 'assistant',
    order: 1,
    payload: {content: 'synthetic', reasoningContent: '', timestamp: '2026-10-20T00:00:00.000Z', completedTimestamp: '', toolCalls: []},
  }];
  const avatar = {
    kind: 'agent' as const,
    code: 'DataAgent',
    version: 'DataAgentAvatarHash_1234567890',
    mimeType: 'image/png' as const,
    byteLength: 1,
  };
  const request = jest.fn(async () => ({
    ok: true,
    profile: {displayName: 'Fixture', avatarUrl: '', avatar: null},
    configured: true,
    projects: [],
    assistants: [{
      code: 'DataAgent',
      name: '数据头像 Agent',
      icon: '',
      avatar,
      enabled: true,
      model: 'Fixture | model',
      defaultProjectId: '',
      defaultProjectName: '',
      mcpCount: 0,
      skillCount: 0,
      capabilities: ['chat'],
    }],
  }));
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    root = TestRenderer.create(
      <WorkspaceShell
        desktop={{id: 'desktop-avatar-ui-fixture', name: 'Fixture Desktop', status: '在线'} as DesktopRuntime}
        request={request as RemoteRequest}
        requestTracked={jest.fn() as RemoteTrackedRequest}
        subscribeEvents={() => () => undefined}
        onHome={jest.fn()}
      />,
    );
    await Promise.resolve();
    await Promise.resolve();
  });
  const cardAvatar = root.root.findAllByType(Image).find(node =>
    node.props.source?.uri === 'file:///cache/DataAgent-DataAgentAvatarHash_1234567890.png',
  );
  expect(cardAvatar).toBeTruthy();
  await act(async () => {
    await button(root, '数据头像 Agent').props.onPress();
    await Promise.resolve();
    await Promise.resolve();
  });
  const headerAvatar = root.root.findAllByType(Image).find(node =>
    node.props.source?.uri === 'file:///cache/DataAgent-DataAgentAvatarHash_1234567890.png',
  );
  expect(headerAvatar).toBeTruthy();
  await act(async () => root.unmount());
});


test.each([
  ['remote_client_closed', '连接被重置，正在恢复。'],
  ['remote_response_too_large', 'Desktop 返回的数据过大，当前请求未完成；连接仍保留。'],
  ['remote_response_invalid', 'Desktop 返回的数据格式异常，当前请求未完成；连接仍保留。'],
])('maps bootstrap error %s to an understandable notice', async (code, notice) => {
  const failingRequest = jest.fn(async () => {
    throw new Error(code);
  });
  let noticeRoot!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    noticeRoot = TestRenderer.create(
      <WorkspaceShell
        desktop={{id: 'desktop-shell-closed', name: 'Fixture Desktop', status: '在线'} as DesktopRuntime}
        request={failingRequest as RemoteRequest}
        requestTracked={jest.fn() as RemoteTrackedRequest}
        subscribeEvents={() => () => undefined}
        onHome={jest.fn()}
      />,
    );
    await Promise.resolve();
  });
  const renderedText = noticeRoot.root.findAllByType(Text).flatMap(node =>
    typeof node.props.children === 'string' ? [node.props.children] : [],
  );
  expect(renderedText).toContain(notice);
  expect(renderedText).not.toContain(code);
  await act(async () => noticeRoot.unmount());
});

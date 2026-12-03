import {FileSystem} from 'react-native-file-access';
import type {ConversationMessagesResult, RemoteRequest} from '../src/remote/api';
import type {PairedDesktop} from '../src/domain/pairing';
import {clearConversationPreviews, readConversationPreview, registerConversationPreviews, removeConversationPreview, storeConversationPreview} from '../src/services/conversationPreviewCache';

const desktop = {id: 'synthetic-preview-pairing', desktopIdentityPublicKey: 'fixture-pub', pairedAt: 'fixture-pair-1'} as PairedDesktop;
const request = () => jest.fn() as RemoteRequest;
const page = (id = 'chat-a') => ({
  ok: true,
  conversation: {conversationId: id, title: 'Cached title', revision: 3, project: null},
  messages: [{role: 'assistant', order: 2, uiMessageId: 'row-2', messageId: 'msg-2', payload: {
    content: ['Cached response', {type: 'image_url', url: 'PRIVATE_MEDIA'}, {type: 'text', text: '<audio src="data:audio/wav;base64,AAAA">x</audio>'}],
    reasoningContent: 'NO_REASONING', toolCalls: [{arguments: 'NO_ARGS'}], status: '',
  }}],
  tasks: [{content: 'NO_TASKS'}], page: {hasMore: true, nextBeforeUiOrder: 1, pageSize: 50},
} as unknown as ConversationMessagesResult);

beforeEach(() => {
  const files = new Map<string, string>();
  jest.mocked(FileSystem.exists).mockImplementation(async path => files.has(path));
  jest.mocked(FileSystem.writeFile).mockImplementation(async (path, value) => {files.set(path, value);});
  jest.mocked(FileSystem.readFile).mockImplementation(async path => files.get(path) || '');
  jest.mocked(FileSystem.mv).mockImplementation(async (from, to) => {files.set(to, files.get(from) || ''); files.delete(from);});
  jest.mocked(FileSystem.unlink).mockImplementation(async path => {files.delete(path);});
});
afterEach(async () => {await clearConversationPreviews(desktop.id); jest.resetAllMocks();});

it('restores recent text only across app sessions and clears it on unpair', async () => {
  const before = request();
  await registerConversationPreviews(desktop, before);
  await storeConversationPreview(before, desktop.id, page());
  const after = request();
  await registerConversationPreviews(desktop, after);
  const value = await readConversationPreview(after, desktop.id, 'chat-a');
  expect(value?.messages[0].payload.content).toBe('Cached response\n[媒体]');
  expect(value?.page.hasMore).toBe(false);
  expect(JSON.stringify(value)).not.toMatch(/PRIVATE_MEDIA|NO_REASONING|NO_ARGS|NO_TASKS|base64/);
  expect(await readConversationPreview(before, desktop.id, 'chat-a')).toBeUndefined();
  await clearConversationPreviews(desktop.id);
  expect(await readConversationPreview(after, desktop.id, 'chat-a')).toBeUndefined();
  const fresh = request();
  await registerConversationPreviews(desktop, fresh);
  expect(await readConversationPreview(fresh, desktop.id, 'chat-a')).toBeUndefined();
});

it('isolates re-pairing and removes deleted previews without reviving them on hydrate', async () => {
  const before = request();
  await registerConversationPreviews(desktop, before);
  await storeConversationPreview(before, desktop.id, page());
  const after = request();
  registerConversationPreviews(desktop, after);
  await removeConversationPreview(after, desktop.id, 'chat-a');
  expect(await readConversationPreview(after, desktop.id, 'chat-a')).toBeUndefined();
  await storeConversationPreview(after, desktop.id, page('chat-b'));
  const repaired = request();
  await registerConversationPreviews({...desktop, pairedAt: 'fixture-pair-2'}, repaired);
  expect(await readConversationPreview(repaired, desktop.id, 'chat-b')).toBeUndefined();
  expect(await readConversationPreview(after, desktop.id, 'chat-b')).toBeUndefined();
});

import {Dirs, FileSystem} from 'react-native-file-access';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import type {PairedDesktop} from '../domain/pairing';
import type {ConversationMessagesResult, RemoteMessage, RemoteRequest} from '../remote/api';
import {utf8ToBytes} from '../remote/utf8';
import {ensureCacheDirectory} from './cacheDirectory';

type Page = ConversationMessagesResult;
type Scope = {
  identity: string;
  file: string;
  pages: Map<string, Page>;
  touched: Set<string>;
  hydrating: boolean;
  ready: Promise<void>;
};
const root = `${Dirs.CacheDir}/anywhere-chat-previews`;
const hash = (s: string) => bytesToHex(sha256(utf8ToBytes(s)));
const owners = new Map<string, Scope>();
const jobs = new Map<string, Promise<void>>();
const registrations = new WeakMap<RemoteRequest, Map<string, Scope>>();
const maxRows = 30;
const maxPages = 6;
const maxFileBytes = 3 * 1024 * 1024;

function scoped(request: RemoteRequest, id: string) {
  const scope = registrations.get(request)?.get(id);
  return scope && owners.get(scope.file) === scope ? scope : undefined;
}

function serialize(file: string, work: () => Promise<void>) {
  const job = (jobs.get(file) || Promise.resolve()).catch(() => undefined).then(work).catch(() => undefined);
  jobs.set(file, job);
  job.then(() => { if (jobs.get(file) === job) jobs.delete(file); });
  return job;
}

function text(content: unknown): string {
  if (Array.isArray(content)) return content.map(item => {
    if (typeof item === 'string') return text(item);
    return item && ['text', 'input_text', 'output_text'].includes(item.type) ? text(item.text) : '';
  }).filter(Boolean).join('\n').slice(0, 6000);
  if (typeof content !== 'string') return '';
  return content
    .replace(/<(audio|video|picture|svg|iframe)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '[媒体]')
    .replace(/<(?:img|source|object|embed)\b[^>]*(?:>|$)/gi, '[媒体]')
    .replace(/!\[[^\]\n]*\]\([^\n]*?\)/g, '[图片]')
    .replace(/\b(?:data:(?:image|audio|video|application)\/[^\s<>"'`)]+|(?:anywhere-media|blob|file):[^\s<>"'`)]+)/gi, '[媒体]')
    .slice(0, 6000);
}

function previewRow(message: RemoteMessage): RemoteMessage | null {
  if (!message || !['user', 'assistant'].includes(message.role) || !message.uiMessageId || !Number.isFinite(message.order)) return null;
  const p = message.payload;
  if (!p || ['streaming', 'generating', 'pending', 'executing'].includes(p.status)) return null;
  const content = text(p.content) || '[打开连接后加载完整消息]';
  return {
    messageId: message.messageId, uiMessageId: message.uiMessageId, role: message.role, order: message.order,
    payload: {content, timestamp: text(p.timestamp), completedTimestamp: text(p.completedTimestamp), aiName: text(p.aiName),
      reasoningContent: '', summary: '', summaryPrefix: '', voiceName: '', status: '', toolCalls: []},
  };
}

function previewPage(page: Page): Page {
  const c = page.conversation;
  return {
    ok: true,
    conversation: {conversationId: c.conversationId, title: text(c.title), revision: c.revision, createdAt: c.createdAt, updatedAt: c.updatedAt, model: text(c.model), project: null},
    messages: page.messages.slice(-maxRows).map(previewRow).filter((row): row is RemoteMessage => !!row),
    // A preview is not an authoritative page or a history merge base.
    page: {pageSize: 50, hasMore: false, nextBeforeUiOrder: null},
  };
}

export function registerConversationPreviews(desktop: PairedDesktop, request: RemoteRequest) {
  const identity = hash(JSON.stringify([desktop.desktopIdentityPublicKey, desktop.pairedAt]));
  const existing = scoped(request, desktop.id);
  if (existing?.identity === identity) return existing.ready;
  const file = `${root}/${hash(desktop.id)}.json`;
  const scope: Scope = {identity, file, pages: new Map(), touched: new Set(), ready: Promise.resolve(), hydrating: true};
  let map = registrations.get(request);
  if (!map) {map = new Map(); registrations.set(request, map);}
  map.set(desktop.id, scope);
  owners.set(file, scope);
  scope.ready = serialize(file, async () => {
    if (owners.get(file) !== scope || !(await FileSystem.exists(file))) return;
    if ((await FileSystem.stat(file)).size > maxFileBytes) return;
    const saved = JSON.parse(await FileSystem.readFile(file, 'utf8'));
    if (owners.get(file) !== scope) return;
    if (saved.version !== 1 || saved.identity !== identity || !Array.isArray(saved.pages)) {
      await FileSystem.unlink(file).catch(() => undefined);
      return;
    }
    for (const page of saved.pages.slice(-maxPages)) {
      const id = page?.conversation?.conversationId;
      if (typeof id === 'string' && id && !scope.touched.has(id) && Array.isArray(page.messages)) scope.pages.set(id, previewPage(page));
    }
  }).then(() => {
    scope.hydrating = false;
    scope.touched.clear();
  });
  return scope.ready;
}

export function peekConversationPreview(request: RemoteRequest, desktopId: string, id: string) {
  return scoped(request, desktopId)?.pages.get(id);
}

export async function readConversationPreview(request: RemoteRequest, desktopId: string, id: string) {
  const scope = scoped(request, desktopId);
  await scope?.ready;
  return scoped(request, desktopId) === scope ? scope?.pages.get(id) : undefined;
}

function persist(scope: Scope) {
  return serialize(scope.file, async () => {
    if (owners.get(scope.file) !== scope) return;
    const pages = [...scope.pages.values()].slice(-maxPages);
    const tmp = `${scope.file}.tmp`;
    if (!pages.length) {
      await Promise.all([scope.file, tmp].map(path => FileSystem.unlink(path).catch(() => undefined)));
      return;
    }
    await ensureCacheDirectory(root);
    let data = JSON.stringify({version: 1, identity: scope.identity, pages});
    while (data.length * 4 > maxFileBytes && pages.length) {
      pages.shift();
      data = JSON.stringify({version: 1, identity: scope.identity, pages});
    }
    await FileSystem.writeFile(tmp, data, 'utf8');
    if (owners.get(scope.file) === scope) await FileSystem.mv(tmp, scope.file);
  });
}

export function storeConversationPreview(request: RemoteRequest, desktopId: string, page: Page) {
  const scope = scoped(request, desktopId);
  if (!scope) return;
  const id = page.conversation.conversationId;
  const preview = previewPage(page);
  if (JSON.stringify(scope.pages.get(id)) === JSON.stringify(preview)) return;
  if (scope.hydrating) scope.touched.add(id);
  scope.pages.delete(id);
  if (preview.messages.length) scope.pages.set(id, preview);
  while (scope.pages.size > maxPages) scope.pages.delete(scope.pages.keys().next().value!);
  return persist(scope);
}

export function removeConversationPreview(request: RemoteRequest, desktopId: string, id: string) {
  const scope = scoped(request, desktopId);
  if (!scope) return;
  if (scope.hydrating) scope.touched.add(id);
  scope.pages.delete(id);
  return persist(scope);
}

export function clearConversationPreviews(desktopId: string) {
  const file = `${root}/${hash(desktopId)}.json`;
  owners.delete(file);
  return serialize(file, async () => {
    await Promise.all([file, `${file}.tmp`].map(path => FileSystem.unlink(path).catch(() => undefined)));
  });
}

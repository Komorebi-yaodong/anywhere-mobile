import { Dirs, FileSystem } from 'react-native-file-access';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { PairedDesktop } from '../domain/pairing';
import { ensureCacheDirectory } from './cacheDirectory';
import {
  createAdaptiveChunkSizer,
  transferBudget,
  TRANSFER_MAX_CHUNK_BYTES,
} from '../remote/adaptiveTransfer';
import type { RemoteRequest } from '../remote/api';
import { decodeBase64Url, normalizeIdentifier } from '../remote/protocol';
import { utf8ToBytes } from '../remote/utf8';

const cacheDirectory = `${Dirs.CacheDir}/anywhere-conversation-media`;
const cacheAgeMs = 7 * 24 * 60 * 60 * 1000;
const maxBytes = 25 * 1024 * 1024;
const chunkBytes = 96 * 1024;
// Images share the Desktop-to-Mobile wire with heartbeat and control traffic.
const maxImageChunkBytes = 1024 * 1024;

type MediaReply = {
  ok: true;
  mediaId: string;
  mimeType: string;
  totalBytes: number;
  sha256: string;
  offset: number;
  byteLength: number;
  data: string;
  adaptive?: boolean;
  maxChunkBytes?: number;
};
type MediaIdentity = Pick<MediaReply, 'mimeType' | 'totalBytes' | 'sha256'>;
type CacheEntry = MediaIdentity & { uri: string; expiresAt: string };
type MediaScope = { key: string; legacy: boolean };
const scopes = new WeakMap<RemoteRequest, Map<string, MediaScope>>();
const pendingRefs = new WeakMap<
  RemoteRequest,
  Map<string, Promise<CacheEntry>>
>();
const pendingImages = new Map<string, Promise<CacheEntry>>();
const legacyImages = new Map<string, string>();
const maxLegacyAliases = 512;
const digest = (value: string) => bytesToHex(sha256(utf8ToBytes(value)));
const mimeExtensions: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-m4v': 'm4v',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
  'audio/webm': 'webm',
};

export function registerConversationMediaDesktop(
  desktop: PairedDesktop,
  request: RemoteRequest,
  allowLegacy = true,
) {
  let byDesktop = scopes.get(request);
  if (!byDesktop) {
    byDesktop = new Map();
    scopes.set(request, byDesktop);
  }
  const key = digest(
    JSON.stringify([
      desktop.id,
      desktop.desktopIdentityPublicKey,
      desktop.pairedAt,
    ]),
  );
  if (byDesktop.get(desktop.id)?.key !== key)
    byDesktop.set(desktop.id, { key, legacy: allowLegacy });
}

export function forgetConversationMediaDesktop(
  desktopId: string,
  request: RemoteRequest,
) {
  scopes.get(request)?.delete(desktopId);
}

function createBudget(slots: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (active < slots) active++;
    else await new Promise<void>(resolve => queue.push(resolve));
    try {
      return await work();
    } finally {
      const next = queue.shift();
      if (next) next();
      else active--;
    }
  };
}

// Metadata can hash a file on Desktop: bound it separately from payload chunks.
const withMetadataSlot = createBudget(2);
const withImageChunk = createBudget(1);

function legacyPath(desktopId: string, mediaId: string, extension: string) {
  const safe = (value: string) =>
    value.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 160);
  return `${cacheDirectory}/${safe(desktopId)}-${safe(mediaId)}.${extension}`;
}
const uri = (path: string) => `file://${path}`;
const metaPath = (path: string) => `${path}.json`;
const validSha256 = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);

async function removeCache(path: string) {
  await Promise.all([
    FileSystem.unlink(path).catch(() => undefined),
    FileSystem.unlink(metaPath(path)).catch(() => undefined),
  ]);
}
async function readValid(
  path: string,
  expected: MediaIdentity,
): Promise<CacheEntry | null> {
  try {
    const value = JSON.parse(
      await FileSystem.readFile(metaPath(path), 'utf8'),
    ) as CacheEntry;
    const expiresAt = Date.parse(value.expiresAt);
    if (
      value.uri !== uri(path) ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= Date.now() ||
      value.mimeType !== expected.mimeType ||
      value.totalBytes !== expected.totalBytes ||
      !validSha256(value.sha256) ||
      value.sha256.toLowerCase() !== expected.sha256 ||
      !(await FileSystem.exists(path))
    )
      return null;
    const stat = await FileSystem.stat(path);
    if (
      stat.size !== expected.totalBytes ||
      (await FileSystem.hash(path, 'SHA-256')).toLowerCase() !== expected.sha256
    )
      return null;
    return value;
  } catch {
    return null;
  }
}

/** Downloads only opaque Desktop-issued media IDs. The hash never authorizes a read. */
export async function getConversationMediaCache({
  desktopId,
  conversationId,
  mediaId,
  request,
}: {
  desktopId: string;
  conversationId: string;
  mediaId: string;
  request: RemoteRequest;
}): Promise<CacheEntry> {
  const safeDesktopId = normalizeIdentifier(desktopId, 'desktopId');
  const safeConversationId = normalizeIdentifier(
    conversationId,
    'conversationId',
    { minLength: 16 },
  );
  const safeMediaId = normalizeIdentifier(mediaId, 'mediaId', {
    minLength: 16,
  });
  const currentScope = () => scopes.get(request)?.get(safeDesktopId);
  const scope = currentScope();
  const assertCurrent = () => {
    if (currentScope() !== scope) throw new Error('桌面配对已变化。');
  };
  // Unregistered integrations still must authorize every reference and never
  // share in-flight metadata across request functions.
  const scopeKey =
    scope?.key || digest(JSON.stringify([safeDesktopId, 'unregistered']));
  const key = JSON.stringify([scopeKey, safeConversationId, safeMediaId]);
  let refs = pendingRefs.get(request);
  if (!refs) {
    refs = new Map();
    pendingRefs.set(request, refs);
  }
  const existing = refs.get(key);
  if (existing) return existing;
  const params = { conversationId: safeConversationId, mediaId: safeMediaId };
  const run = (async () => {
    const metadata = await withMetadataSlot(() => {
      assertCurrent();
      return request<MediaReply>(
        safeDesktopId,
        'conversation.media.get',
        { ...params, offset: 0, length: 0 },
        30_000,
      );
    });
    assertCurrent();
    if (
      !metadata?.ok ||
      metadata.mediaId !== safeMediaId ||
      !Number.isSafeInteger(metadata.totalBytes) ||
      metadata.offset !== 0 ||
      metadata.byteLength !== 0 ||
      metadata.data !== '' ||
      metadata.totalBytes < 1 ||
      metadata.totalBytes > maxBytes ||
      !validSha256(metadata.sha256) ||
      !Object.hasOwn(mimeExtensions, metadata.mimeType) ||
      (metadata.adaptive && metadata.maxChunkBytes !== TRANSFER_MAX_CHUNK_BYTES)
    )
      throw new Error('媒体元数据无效。');
    const expected = {
      mimeType: metadata.mimeType,
      totalBytes: metadata.totalBytes,
      sha256: metadata.sha256.toLowerCase(),
    };
    const extension = mimeExtensions[expected.mimeType];
    const image = expected.mimeType.startsWith('image/');
    const legacy = legacyPath(safeDesktopId, safeMediaId, extension);
    const filePath = image
      ? `${cacheDirectory}/image-v2-${scopeKey}-${expected.sha256}-${expected.totalBytes}.${extension}`
      : legacy;
    const transfer = image ? pendingImages.get(filePath) : undefined;
    if (transfer) {
      const entry = await transfer;
      assertCurrent();
      return entry;
    }
    const work = (async () => {
      const cached = await readValid(filePath, expected);
      if (cached) return cached;
      const entry: CacheEntry = {
        ...expected,
        uri: uri(filePath),
        expiresAt: new Date(Date.now() + cacheAgeMs).toISOString(),
      };
      if (image && scope?.legacy === true) {
        const alias = legacyImages.get(filePath);
        const old =
          (alias ? await readValid(alias, expected) : null) ??
          (await readValid(legacy, expected));
        assertCurrent();
        if (old) {
          // Keep the old URI valid for any already mounted viewer. Reuse it
          // without transferring or creating a duplicate of the image bytes.
          legacyImages.delete(filePath);
          legacyImages.set(filePath, old.uri.slice(7));
          while (legacyImages.size > maxLegacyAliases)
            legacyImages.delete(legacyImages.keys().next().value!);
          return old;
        }
        legacyImages.delete(filePath);
      }
      const sizing = metadata.adaptive
        ? createAdaptiveChunkSizer(
            image ? maxImageChunkBytes : TRANSFER_MAX_CHUNK_BYTES,
          )
        : null;
      const maximum = sizing
        ? image
          ? maxImageChunkBytes
          : TRANSFER_MAX_CHUNK_BYTES
        : chunkBytes;
      await ensureCacheDirectory(cacheDirectory);
      const temporary = `${filePath}.part`;
      await FileSystem.unlink(temporary).catch(() => undefined);
      try {
        for (let offset = 0; offset < expected.totalBytes; ) {
          const length = sizing
            ? sizing.next(expected.totalBytes - offset)
            : Math.min(chunkBytes, expected.totalBytes - offset);
          const receive = async () => {
            assertCurrent();
            const release = await transferBudget.acquire(length);
            const tick = Date.now();
            try {
              assertCurrent();
              const reply = await request<MediaReply>(
                safeDesktopId,
                'conversation.media.get',
                { ...params, offset, length },
                60_000,
              );
              assertCurrent();
              if (
                !reply?.ok ||
                reply.mediaId !== safeMediaId ||
                reply.offset !== offset ||
                reply.byteLength !== length ||
                reply.mimeType !== expected.mimeType ||
                reply.totalBytes !== expected.totalBytes ||
                !validSha256(reply.sha256) ||
                reply.sha256.toLowerCase() !== expected.sha256
              )
                throw new Error('媒体分块无效。');
              const processing = Date.now();
              const bytes = decodeBase64Url(reply.data, 'media.data', {
                minBytes: length,
                maxBytes: maximum,
              });
              const validLength = bytes.length === length;
              bytes.fill(0);
              if (!validLength) throw new Error('媒体分块长度错误。');
              const base64 = reply.data.replace(/-/g, '+').replace(/_/g, '/');
              if (offset === 0)
                await FileSystem.writeFile(temporary, base64, 'base64');
              else await FileSystem.appendFile(temporary, base64, 'base64');
              sizing?.observe(
                length,
                Date.now() - tick,
                Date.now() - processing,
              );
            } finally {
              release();
            }
          };
          if (image) await withImageChunk(receive);
          else await receive();
          offset += length;
        }
        const stat = await FileSystem.stat(temporary);
        const actual = await FileSystem.hash(temporary, 'SHA-256');
        if (
          stat.size !== expected.totalBytes ||
          actual.toLowerCase() !== expected.sha256
        )
          throw new Error('媒体缓存完整性校验失败。');
        assertCurrent();
        await removeCache(filePath);
        await FileSystem.mv(temporary, filePath);
        await FileSystem.writeFile(
          metaPath(filePath),
          JSON.stringify(entry),
          'utf8',
        );
        return entry;
      } finally {
        await FileSystem.unlink(temporary).catch(() => undefined);
      }
    })();
    if (image) pendingImages.set(filePath, work);
    try {
      const entry = await work;
      assertCurrent();
      return entry;
    } finally {
      if (image && pendingImages.get(filePath) === work)
        pendingImages.delete(filePath);
    }
  })();
  refs.set(key, run);
  try {
    return await run;
  } finally {
    if (refs.get(key) === run) refs.delete(key);
  }
}

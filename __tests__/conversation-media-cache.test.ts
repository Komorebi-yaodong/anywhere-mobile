import { FileSystem } from 'react-native-file-access';
import { sha256 as hashBytes } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { fromByteArray, toByteArray } from 'base64-js';
import { utf8ToBytes } from '../src/remote/utf8';
import type { PairedDesktop } from '../src/domain/pairing';
import { decodeUtf8, encodeBase64Url } from '../src/remote/protocol';

import {
  getConversationMediaCache,
  registerConversationMediaDesktop,
  forgetConversationMediaDesktop,
} from '../src/services/conversationMediaCache';
import type { RemoteRequest } from '../src/remote/api';

const mediaId = 'opaque_media_fixture_0001';
const conversationId = 'conversation-cache-fixture-0001';

beforeEach(() => {
  jest.clearAllMocks();
  (FileSystem.stat as unknown as jest.Mock).mockResolvedValue({
    size: 3,
    type: 'file',
  });
});

test('concurrent copies with different opaque IDs share first write instead of colliding on mkdir', async () => {
  let exists = false;
  (FileSystem.exists as jest.Mock).mockImplementation(
    async path => path === '/cache/anywhere-conversation-media' && exists,
  );
  (FileSystem.mkdir as jest.Mock).mockImplementation(async () => {
    if (exists) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
    exists = true;
    return '/cache/anywhere-conversation-media';
  });
  (FileSystem.readFile as jest.Mock).mockRejectedValue(
    new Error('empty cache'),
  );
  const request = jest.fn(async (_desktop, _method, params = {}) => ({
    ok: true,
    mediaId: params.mediaId,
    mimeType: 'image/png',
    totalBytes: 3,
    sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    offset: params.offset,
    byteLength: params.length ? 3 : 0,
    data: params.length ? 'YWJj' : '',
  })) as RemoteRequest;
  const images = await Promise.all(
    [
      'first_concurrent_image_001',
      'first_concurrent_image_002',
      'first_concurrent_image_003',
    ].map(id =>
      getConversationMediaCache({
        desktopId: 'desktop-concurrent-fixture',
        conversationId,
        mediaId: id,
        request,
      }),
    ),
  );
  expect(images).toHaveLength(3);
  expect(FileSystem.mkdir).toHaveBeenCalledTimes(1);
  expect(FileSystem.mv).toHaveBeenCalledTimes(1);
  expect(new Set(images.map(item => item.uri)).size).toBe(1);
  expect(
    (FileSystem.writeFile as jest.Mock).mock.calls
      .filter(([, , encoding]) => encoding === 'base64')
      .every(([path]) => path.endsWith('.part')),
  ).toBe(true);
  (FileSystem.exists as jest.Mock).mockResolvedValue(false);
  (FileSystem.mkdir as jest.Mock).mockResolvedValue('/cache');
  (FileSystem.readFile as jest.Mock).mockResolvedValue('');
});

test('failed downloads discard their partial file and can be retried without accepting corrupt bytes', async () => {
  const sha256 =
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  let fail = true;
  const rpc = jest.fn(async (_desktop, _method, params) => {
    if (params.length && fail) throw new Error('synthetic connection lost');
    return {
      ok: true,
      mediaId: params.mediaId,
      mimeType: 'image/png',
      totalBytes: 3,
      sha256,
      offset: params.offset,
      byteLength: params.length ? 3 : 0,
      data: params.length ? 'YWJj' : '',
    };
  });
  const args = {
    desktopId: 'desktop-retry-cache',
    conversationId,
    mediaId: 'retry_cache_image_0001',
    request: rpc as RemoteRequest,
  };
  await expect(getConversationMediaCache(args)).rejects.toThrow(
    'connection lost',
  );
  expect(FileSystem.unlink).toHaveBeenCalledWith(
    expect.stringMatching(/\.part$/),
  );
  expect(FileSystem.mv).not.toHaveBeenCalled();
  fail = false;
  await expect(getConversationMediaCache(args)).resolves.toMatchObject({
    sha256,
  });
  expect(FileSystem.mv).toHaveBeenCalledTimes(1);
});

test('downloads negotiated media in adaptive chunks and writes exactly the requested contiguous bytes', async () => {
  const total = 4 * 1024 * 1024 + 17;
  const sha256 =
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const lengths: number[] = [];
  let next = 0,
    clock = 1000;
  const time = jest.spyOn(Date, 'now').mockImplementation(() => clock);
  (FileSystem.readFile as jest.Mock).mockResolvedValue('');
  (FileSystem.exists as jest.Mock).mockResolvedValue(false);
  (FileSystem.stat as jest.Mock).mockResolvedValue({
    size: total,
    type: 'file',
  });
  const rpc = jest.fn(async (_desktop, _method, params: any = {}) => {
    const length = Number(params.length);
    clock += 50;
    if (length) {
      expect(params.offset).toBe(next);
      next += length;
      lengths.push(length);
    }
    return {
      ok: true,
      adaptive: true,
      maxChunkBytes: 8 * 1024 * 1024,
      mediaId: params.mediaId,
      mimeType: 'audio/wav',
      totalBytes: total,
      sha256,
      offset: params.offset,
      byteLength: length,
      data: length
        ? require('../src/remote/protocol').encodeBase64Url(
            new Uint8Array(length),
          )
        : '',
    };
  });
  try {
    await expect(
      getConversationMediaCache({
        desktopId: 'desktop-adaptive-cache',
        conversationId,
        mediaId: 'media_adaptive_cache_0001',
        request: rpc as RemoteRequest,
      }),
    ).resolves.toMatchObject({ totalBytes: total });
    expect(lengths[0]).toBe(512 * 1024);
    expect(lengths[1]).toBe(512 * 1024);
    expect(lengths.some(length => length >= 1024 * 1024)).toBe(true);
    expect(next).toBe(total);
  } finally {
    time.mockRestore();
  }
});

test('downloads opaque local media only through the conversation-bound chunk API', async () => {
  const sha256 =
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const requestMock = jest.fn(
    async (
      _desktopId: string,
      method: string,
      params?: Record<string, unknown>,
    ) => {
      expect(method).toBe('conversation.media.get');
      expect(params).toMatchObject({ conversationId, mediaId });
      if (params?.length === 0)
        return {
          ok: true,
          mediaId,
          mimeType: 'audio/mpeg',
          totalBytes: 3,
          sha256,
          offset: 0,
          byteLength: 0,
          data: '',
        };
      return {
        ok: true,
        mediaId,
        mimeType: 'audio/mpeg',
        totalBytes: 3,
        sha256,
        offset: 0,
        byteLength: 3,
        data: 'YWJj',
      };
    },
  );
  const request = requestMock as unknown as RemoteRequest;
  const cache = await getConversationMediaCache({
    desktopId: 'desktop-cache-fixture',
    conversationId,
    mediaId,
    request,
  });
  expect(cache.uri).toContain(mediaId);
  expect(cache.mimeType).toBe('audio/mpeg');
  expect(requestMock).toHaveBeenCalledTimes(2);
  expect(requestMock.mock.calls[0][2]).toMatchObject({ offset: 0, length: 0 });
  expect(FileSystem.writeFile).toHaveBeenCalled();
  expect(FileSystem.hash).toHaveBeenCalledWith(expect.any(String), 'SHA-256');
});

const cacheRoot = '/cache/anywhere-conversation-media';
const shaOf = (bytes: Uint8Array) => bytesToHex(hashBytes(bytes));
const diskBytes = (value: string, encoding: string) =>
  encoding === 'base64'
    ? toByteArray(value.padEnd(Math.ceil(value.length / 4) * 4, '='))
    : utf8ToBytes(value);

function mockDisk() {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  jest
    .mocked(FileSystem.exists)
    .mockImplementation(async path => files.has(path) || dirs.has(path));
  jest.mocked(FileSystem.mkdir).mockImplementation(async path => {
    dirs.add(path);
    return path;
  });
  jest
    .mocked(FileSystem.readFile)
    .mockImplementation(async (path, encoding = 'utf8') => {
      if (!files.has(path)) throw new Error('missing');
      const data = files.get(path)!;
      return encoding === 'base64' ? fromByteArray(data) : decodeUtf8(data);
    });
  jest
    .mocked(FileSystem.writeFile)
    .mockImplementation(async (path, value, encoding = 'utf8') => {
      files.set(path, diskBytes(value, encoding));
    });
  jest
    .mocked(FileSystem.appendFile)
    .mockImplementation(async (path, value, encoding = 'utf8') => {
      const old = files.get(path)!;
      const next = diskBytes(value, encoding);
      const merged = new Uint8Array(old.length + next.length);
      merged.set(old);
      merged.set(next, old.length);
      files.set(path, merged);
    });
  jest.mocked(FileSystem.stat).mockImplementation(async path => {
    if (!files.has(path)) throw new Error('missing');
    return {
      size: files.get(path)!.length,
      type: 'file',
      lastModified: Date.now(),
      filename: path,
      path,
    };
  });
  jest
    .mocked(FileSystem.hash)
    .mockImplementation(async path => shaOf(files.get(path)!));
  jest.mocked(FileSystem.unlink).mockImplementation(async path => {
    files.delete(path);
  });
  jest.mocked(FileSystem.mv).mockImplementation(async (from, to) => {
    if (!files.has(from)) throw new Error('missing');
    files.set(to, files.get(from)!);
    files.delete(from);
  });
  return files;
}

function fakeDesktop(
  images: Map<string, Uint8Array>,
  { adaptive = false, strictConversation = '', corrupt = false } = {},
) {
  let activeMeta = 0,
    activeChunks = 0,
    metaPeak = 0,
    chunkPeak = 0;
  const rpc = jest.fn(async (_desktop, method, params = {}) => {
    expect(method).toBe('conversation.media.get');
    const id = String(params.mediaId),
      length = Number(params.length),
      offset = Number(params.offset);
    if (strictConversation && params.conversationId !== strictConversation)
      throw new Error('synthetic authorization failure');
    const bytes = images.get(id);
    if (!bytes) throw new Error('unknown fixture');
    if (length) {
      activeChunks++;
      chunkPeak = Math.max(chunkPeak, activeChunks);
    } else {
      activeMeta++;
      metaPeak = Math.max(metaPeak, activeMeta);
    }
    await new Promise<void>(resolve => setImmediate(resolve));
    if (length) activeChunks--;
    else activeMeta--;
    const chunk = bytes.subarray(offset, offset + length);
    return {
      ok: true,
      mediaId: id,
      mimeType: 'image/png',
      totalBytes: bytes.length,
      sha256: shaOf(bytes),
      offset,
      byteLength: chunk.length,
      data: chunk.length
        ? encodeBase64Url(corrupt ? new Uint8Array(chunk.length) : chunk)
        : '',
      ...(adaptive ? { adaptive: true, maxChunkBytes: 8 * 1024 * 1024 } : {}),
    };
  });
  return {
    request: rpc as RemoteRequest,
    rpc,
    chunkPeak: () => chunkPeak,
    metaPeak: () => metaPeak,
  };
}
const imageId = (index: number) => `opaque_image_fixture_${index}`;
const pair = (id: string, pairedAt = 'synthetic-pair-1') =>
  ({
    id,
    pairedAt,
    desktopIdentityPublicKey: 'synthetic-public-key',
  } as PairedDesktop);

describe('Desktop images addressed by verified SHA-256', () => {
  let files: Map<string, Uint8Array>;
  beforeEach(() => {
    files = mockDisk();
  });

  test('3 images sent 3 times produce 3 byte downloads and 3 files, including after a new request session', async () => {
    const images = new Map(
      Array.from({ length: 9 }, (_, i) => [
        imageId(i),
        Uint8Array.of((i % 3) + 1, 2, 3),
      ]),
    );
    const desktop = pair('desktop-three-images');
    const first = fakeDesktop(images);
    registerConversationMediaDesktop(desktop, first.request);
    const args = {
      desktopId: desktop.id,
      conversationId,
      request: first.request,
    };
    const result = await Promise.all(
      Array.from(images.keys(), id =>
        getConversationMediaCache({ ...args, mediaId: id }),
      ),
    );
    expect(new Set(result.map(entry => entry.uri))).toHaveProperty('size', 3);
    expect(result[0].uri).toBe(result[3].uri);
    expect(result[1].uri).toBe(result[7].uri);
    expect(
      first.rpc.mock.calls.filter(call => call[2]?.length === 0),
    ).toHaveLength(9);
    expect(
      first.rpc.mock.calls.filter(call => Number(call[2]?.length) > 0),
    ).toHaveLength(3);
    expect(
      [...files.keys()].filter(path => path.endsWith('.png')),
    ).toHaveLength(3);
    expect(first.metaPeak()).toBeLessThanOrEqual(2);
    expect(first.chunkPeak()).toBe(1);
    const next = fakeDesktop(images);
    registerConversationMediaDesktop(desktop, next.request);
    const reopened = await getConversationMediaCache({
      ...args,
      conversationId: 'another-conversation-fixture',
      mediaId: imageId(6),
      request: next.request,
    });
    expect(reopened.uri).toBe(result[0].uri);
    expect(next.rpc.mock.calls.map(call => call[2]?.length)).toEqual([0]);
  });

  test('different large images yield between chunks and never exceed the image limit', async () => {
    const firstBytes = new Uint8Array(2 * 1024 * 1024 + 11).fill(1);
    const secondBytes = new Uint8Array(firstBytes.length).fill(2);
    const thirdBytes = new Uint8Array(firstBytes.length).fill(3);
    const { request, rpc, chunkPeak } = fakeDesktop(
      new Map([
        [imageId(0), firstBytes],
        [imageId(1), secondBytes],
        [imageId(2), thirdBytes],
      ]),
      { adaptive: true },
    );
    await Promise.all(
      [0, 1, 2].map(i =>
        getConversationMediaCache({
          desktopId: 'desktop-many-distinct-images',
          conversationId,
          mediaId: imageId(i),
          request,
        }),
      ),
    );
    const chunks = rpc.mock.calls
      .map(call => call[2])
      .filter(params => Number(params?.length) > 0);
    expect(chunkPeak()).toBe(1);
    expect(
      Math.max(...chunks.map(params => Number(params?.length))),
    ).toBeLessThanOrEqual(1024 * 1024);
    expect(
      new Set(chunks.slice(0, 3).map(params => params?.mediaId)).size,
    ).toBe(3);
    expect([...files.keys()].some(path => path.endsWith('.part'))).toBe(false);
  });

  test('cache does not authorize a wrong conversation or cross a re-pairing', async () => {
    const desktop = pair('desktop-image-pairing');
    const { request, rpc } = fakeDesktop(
      new Map([[mediaId, Uint8Array.of(7)]]),
      { strictConversation: conversationId },
    );
    const args = { desktopId: desktop.id, conversationId, mediaId, request };
    registerConversationMediaDesktop(desktop, request);
    const first = await getConversationMediaCache(args);
    await expect(
      getConversationMediaCache({
        ...args,
        conversationId: 'wrong-conversation-fixture',
      }),
    ).rejects.toThrow('authorization');
    forgetConversationMediaDesktop(desktop.id, request);
    registerConversationMediaDesktop(
      pair(desktop.id, 'synthetic-pair-2'),
      request,
      false,
    );
    expect((await getConversationMediaCache(args)).uri).not.toBe(first.uri);
    expect(
      rpc.mock.calls.filter(call => Number(call[2]?.length) > 0),
    ).toHaveLength(2);
  });

  test('verified old ID cache may be reused by another ID without copying or moving it', async () => {
    const desktop = pair('desktop-legacy-image');
    const bytes = Uint8Array.of(8, 9);
    const differentId = imageId(9);
    const old = `${cacheRoot}/${desktop.id}-${mediaId}.png`;
    files.set(old, bytes);
    files.set(
      `${old}.json`,
      utf8ToBytes(
        JSON.stringify({
          uri: `file://${old}`,
          mimeType: 'image/png',
          sha256: shaOf(bytes),
          totalBytes: bytes.length,
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
      ),
    );
    const { request, rpc } = fakeDesktop(
      new Map([
        [mediaId, bytes],
        [differentId, bytes],
      ]),
    );
    registerConversationMediaDesktop(desktop, request);
    const args = { desktopId: desktop.id, conversationId, request };
    expect((await getConversationMediaCache({ ...args, mediaId })).uri).toBe(
      `file://${old}`,
    );
    expect(
      (await getConversationMediaCache({ ...args, mediaId: differentId })).uri,
    ).toBe(`file://${old}`);
    expect(rpc.mock.calls.map(call => call[2]?.length)).toEqual([0, 0]);
    expect([...files.keys()].filter(path => path.endsWith('.png'))).toEqual([
      old,
    ]);
  });

  test('invalid bytes never become a hash-cache hit and the image can be fetched again', async () => {
    const bytes = new Map([[mediaId, Uint8Array.of(1, 9)]]);
    const desktop = pair('desktop-corrupt-image');
    const args = { desktopId: desktop.id, conversationId, mediaId };
    const bad = fakeDesktop(bytes, { corrupt: true });
    registerConversationMediaDesktop(desktop, bad.request);
    await expect(
      getConversationMediaCache({ ...args, request: bad.request }),
    ).rejects.toThrow('完整性校验失败');
    expect(files.size).toBe(0);
    const good = fakeDesktop(bytes);
    registerConversationMediaDesktop(desktop, good.request);
    await expect(
      getConversationMediaCache({ ...args, request: good.request }),
    ).resolves.toMatchObject({ sha256: shaOf(bytes.get(mediaId)!) });
  });
});

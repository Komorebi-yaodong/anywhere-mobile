import {clearSettings, beginSettingsMutation, endSettingsMutation, settingsMutation, registerSettingsDesktop, applySettingsMutation} from '../services/settingsCache';

import {useCallback, useEffect, useRef, useState} from 'react';
import {version} from '../../package.json';
import {AppState, Platform} from 'react-native';

import {
  orderedPairedEndpoints,
  smartEndpoint,
  validConnectId,
  withDesktopEndpoint,
  type DesktopStatus,
  type PairedDesktop,
  type PairingPayload,
} from '../domain/pairing';
import {RemoteClient, RemoteEventMessage} from '../remote/client';
import {subscribeGatewayEvents} from '../native/PinnedGateway';

import {createEndpointHealth} from '../remote/endpointHealth';
import {describeConnectionFailure, reconnectDelayMs, stableConnectionMs} from '../remote/connectionDiagnostics';
import {pairDesktop} from '../remote/pairingClient';
import {preferNearby} from '../remote/smartConnect';
import {clearConversationPreviews, registerConversationPreviews} from '../services/conversationPreviewCache';
import {forgetConversationMediaDesktop, registerConversationMediaDesktop} from '../services/conversationMediaCache';
import {isAvatarCacheValid} from '../services/avatarResourceCache';
import {
  loadDesktopCredential,
  loadDesktopIndex,
  loadOrCreateDeviceIdentity,
  removeDesktopCredential,
  saveDesktopIndex,
} from '../services/secureStore';

export type DesktopRuntime = PairedDesktop & {
  status: DesktopStatus;
  detail?: string;
  connectionGeneration?: number;
  reconnectFailed?: boolean;
  path?: 'direct';
};



const pingEveryMs = 20_000;
let lastKnownDesktops: DesktopRuntime[] = [];

function deviceModel(): string {
  const constants = Platform.constants as {Brand?: unknown; Model?: unknown};
  return [constants.Brand, constants.Model]
    .filter((value): value is string => typeof value === 'string' && !!value.trim())
    .join(' ')
    .slice(0, 80);
}

function defaultDeviceName(): string {
  return deviceModel() || 'Anywhere Mobile';
}

export function useDesktops() {
  const [desktops, setDesktops] = useState<DesktopRuntime[]>(() => lastKnownDesktops);
  const [desktopsLoaded, setDesktopsLoaded] = useState(false);
  const desktopsRef = useRef<DesktopRuntime[]>([]);
  const clients = useRef(new Map<string, RemoteClient>());

  const endpointHealth = useRef(createEndpointHealth());
  const appState = useRef(AppState.currentState === 'background' || AppState.currentState === 'inactive' ? AppState.currentState : 'active');
  const resumeEpoch = useRef(0);

  const connectGenerations = useRef(new Map<string, number>());
  const connecting = useRef(new Map<string, Promise<void>>());
  const retryCount = useRef(new Map<string, number>());

  const lastFailures = useRef(new Map<string, string>());
  const reconnectTimers = useRef(
    new Map<string, ReturnType<typeof setTimeout>>(),
  );
  const eventListeners = useRef(
    new Set<(desktopId: string, event: RemoteEventMessage) => void>(),
  );

  const replaceDesktops = useCallback((next: DesktopRuntime[]) => {
    desktopsRef.current = next;
    lastKnownDesktops = next;
    setDesktops(next);
  }, []);

  const update = useCallback(
    (id: string, patch: Partial<DesktopRuntime>) => {
      replaceDesktops(
        desktopsRef.current.map(item =>
          item.id === id ? {...item, ...patch} : item,
        ),
      );
    },
    [replaceDesktops],
  );

  const mutationTail = useRef<Promise<unknown>>(Promise.resolve());
  const mutateIndex = useCallback((change: (current: DesktopRuntime[]) => DesktopRuntime[]) => {
    const next = mutationTail.current.catch(() => undefined).then(async () => {
      const before = desktopsRef.current;
      const proposed = change(before);
      await saveDesktopIndex(proposed.map(({status: _status, detail: _detail, connectionGeneration: _generation, reconnectFailed: _reconnectFailed, path: _path, ...desktop}) => desktop));
      // Apply only the requested fields to the latest runtime after storage.
      // The mutation callback must be pure: connection callbacks remain sole
      // owners of status/generation while this persistence lane waits.
      replaceDesktops(change(desktopsRef.current));
    });
    mutationTail.current = next.catch(() => undefined);
    return next;
  }, [replaceDesktops]);



  const clearReconnect = useCallback((desktopId: string) => {
    const timer = reconnectTimers.current.get(desktopId);
    if (timer) {
      clearTimeout(timer);
    }
    reconnectTimers.current.delete(desktopId);
  }, []);

  const connectRef = useRef<(desktop: PairedDesktop) => Promise<void>>(
    async () => undefined,
  );

  const scheduleReconnect = useCallback(
    (desktop: PairedDesktop) => {
      if (!desktopsRef.current.some(item => item.id === desktop.id)) return;
      if (reconnectTimers.current.has(desktop.id)) return;
      if (appState.current !== 'active') {
        update(desktop.id, {status: '离线', detail: '回到前台后恢复连接。'});
        return;
      }
      const attempt = retryCount.current.get(desktop.id) ?? 0;
      const delay = reconnectDelayMs(attempt);
      retryCount.current.set(desktop.id, attempt + 1);
      update(desktop.id, {
        status: '离线',
        detail: [lastFailures.current.get(desktop.id), `${Math.ceil(delay / 1000)} 秒后重连`].filter(Boolean).join('\n'),
      });
      const timer = setTimeout(() => {
        reconnectTimers.current.delete(desktop.id);
        // connect() is the sole failure owner: it updates the user-facing state
        // and schedules at most one next attempt after all safe endpoints fail.
        connectRef.current(desktopsRef.current.find(item => item.id === desktop.id) ?? desktop).catch(() => undefined);
      }, delay);
      reconnectTimers.current.set(desktop.id, timer);
    },
    [update],
  );

  const request = useCallback(
    async <T,>(
      desktopId: string,
      method: string,
      params: Record<string, unknown> = {},
      timeoutMs?: number,
    ): Promise<T> => {
      const client = clients.current.get(desktopId);
      if (!client) {
        throw new Error('桌面未连接。');
      }
      const changesSettings = settingsMutation(method);
      let mutationEnded = false;
      if (changesSettings) beginSettingsMutation(request, desktopId, method, params);
      try {
        const value = await client.request<T>(method, params, timeoutMs);
        if (clients.current.get(desktopId) !== client) throw Object.assign(new Error('连接已更新，请核对原操作结果。'), {code: 'remote_client_closed'});
        if (changesSettings) {mutationEnded = true; endSettingsMutation(request, desktopId, method, params); if (clients.current.get(desktopId) === client) applySettingsMutation(request, desktopId, method, params, value);}
        return value;
      } catch (error) {if (changesSettings && !mutationEnded) endSettingsMutation(request, desktopId, method, params); throw error;}

    },
    [],
  );

  const refreshPath = useCallback((desktop: PairedDesktop, client: RemoteClient) => {
    if (!desktop.connectId || desktop.endpoint !== smartEndpoint(desktop.connectId)) return;
    client.nativeState().then(state => {
      if (clients.current.get(desktop.id) === client && state.path) update(desktop.id, {path: state.path});
    }).catch(() => undefined);
  }, [update]);

  const connect = useCallback(
    async (desktop: PairedDesktop) => {
      if (appState.current !== 'active') return;
      const existing = connecting.current.get(desktop.id);
      if (existing) return existing;
      clearReconnect(desktop.id);
      const generation = (connectGenerations.current.get(desktop.id) || 0) + 1;
      connectGenerations.current.set(desktop.id, generation);
      const run = (async () => {
        const previous = clients.current.get(desktop.id);
        clients.current.delete(desktop.id);
        await previous?.close();
        registerSettingsDesktop(desktop, request).catch(() => undefined);
        const [credential, identity] = await Promise.all([
          loadDesktopCredential(desktop.id),
          loadOrCreateDeviceIdentity(),
        ]);
        if (connectGenerations.current.get(desktop.id) !== generation) return;
        if (!credential) {
          update(desktop.id, {
            status: '错误',
            detail: '请重新扫码配对。',
          });
          return;
        }
        const ranked = endpointHealth.current.order(desktop.id, orderedPairedEndpoints(desktop));
        const candidates = await preferNearby(ranked, desktop.connectId);
        let lastError: unknown = null;
        for (const endpoint of candidates) {
          if (connectGenerations.current.get(desktop.id) !== generation || appState.current !== 'active') return;
          const candidate = withDesktopEndpoint(desktop, endpoint);
          let becameOnline = false;
          let onlineSince: number | undefined;
          const client = new RemoteClient({
            desktop: candidate,
            credential,
            identity,
            onStatus: (status, detail) => {
              const current = clients.current.get(desktop.id);
              if (connectGenerations.current.get(desktop.id) !== generation || current !== client) return;
              if (status === 'online') {
                becameOnline = true;
                onlineSince = Date.now();
                update(desktop.id, {status: '在线', detail: undefined, connectionGeneration: generation, reconnectFailed: false, path: undefined});
              } else if (status === 'connecting' || status === 'handshaking') {
                update(desktop.id, {
                  status: '连接中',
                  detail: [lastFailures.current.get(desktop.id), status === 'handshaking' ? '正在验证 E2EE 会话…' : '正在连接…'].filter(Boolean).join('\n'),
                });
              } else if (status === 'closed') {
                // A welcome alone is not a stable connection. Repeated short
                // sessions retain the retry count instead of looping at 1s.
                if (onlineSince !== undefined && Date.now() - onlineSince >= stableConnectionMs) {
                  retryCount.current.set(desktop.id, 0);
                }
                lastFailures.current.set(desktop.id, describeConnectionFailure(detail));
                if (becameOnline) {
                  // A closed socket cannot keep initialization's Promise as the
                  // deduplication owner; otherwise its next retry may be a no-op.
                  connecting.current.delete(desktop.id);
                  scheduleReconnect(candidate);
                }
              }
            },
            onEvent: event => {
              if (connectGenerations.current.get(desktop.id) !== generation || clients.current.get(desktop.id) !== client) return;
              if (event.event === 'remote.welcome' || event.event === 'remote.connect.changed') {
                const id = event.payload.connectId;
                const known = desktopsRef.current.find(item => item.id === desktop.id);
                if (known && (validConnectId(id) || id === null) && (id ?? undefined) !== known.connectId) {
                  mutateIndex(current => current.map(item => {
                    if (item.id !== desktop.id || connectGenerations.current.get(item.id) !== generation) return item;
                    const endpoints = item.endpoints.filter(url => url !== smartEndpoint(item.connectId));
                    const nextEndpoint = item.endpoint === smartEndpoint(item.connectId)
                      ? (smartEndpoint(id ?? undefined) ?? endpoints[0] ?? item.endpoint) : item.endpoint;
                    return {...item, connectId: id ?? undefined, endpoint: nextEndpoint, endpoints};
                  })).catch(() => undefined);
                }
              }
              for (const listener of eventListeners.current) listener(desktop.id, event);
            },
          });
          clients.current.set(desktop.id, client);
          try {
            await client.connect();

            refreshPath(candidate, client);
            endpointHealth.current.success(desktop.id, endpoint);
            if (connectGenerations.current.get(desktop.id) !== generation || clients.current.get(desktop.id) !== client) {
              await client.close();
              return;
            }
            client.request('remote.device.profile.update', {
              platform: Platform.OS,
              deviceModel: deviceModel(),
              appVersion: version,
            }).catch(() => undefined);
            if (connectGenerations.current.get(desktop.id) !== generation || clients.current.get(desktop.id) !== client) return;
            if (candidate.endpoint !== desktop.endpoint) {
              await mutateIndex(current => current.map(item => item.id === desktop.id && connectGenerations.current.get(desktop.id) === generation
                ? {...item, endpoint: candidate.endpoint, endpoints: candidate.endpoints.filter(url => url !== smartEndpoint(candidate.connectId)), tlsMode: candidate.tlsMode} : item)).catch(() => undefined);
            }
            return;
          } catch (error) {
            lastError = error;

            endpointHealth.current.fail(desktop.id, endpoint);
            if (clients.current.get(desktop.id) === client) clients.current.delete(desktop.id);
            await client.close().catch(() => undefined);
          }
        }
        if (connectGenerations.current.get(desktop.id) === generation) {
          update(desktop.id, {
            status: '离线',
            detail: '正在重新连接…',
            reconnectFailed: (retryCount.current.get(desktop.id) ?? 0) >= 2,
          });
          scheduleReconnect(desktop);
        }
        throw lastError instanceof Error ? lastError : new Error('remote_all_paired_endpoints_unreachable');
      })();
      connecting.current.set(desktop.id, run);
      try {
        return await run;
      } finally {
        if (connecting.current.get(desktop.id) === run) connecting.current.delete(desktop.id);
      }
    },
    [clearReconnect, mutateIndex, scheduleReconnect, update, request, refreshPath],
  );
  connectRef.current = connect;

  const reconnect = useCallback(async (desktopId: string) => {
    const desktop = desktopsRef.current.find(item => item.id === desktopId);
    if (!desktop || appState.current !== 'active') return;
    clearReconnect(desktopId);
    retryCount.current.set(desktopId, 0);
    lastFailures.current.delete(desktopId);
    // Invalidate every callback before cancelling a potentially stalled native
    // handshake. A new attempt must never await the old connect Promise.
    connectGenerations.current.set(desktopId, (connectGenerations.current.get(desktopId) || 0) + 1);
    connecting.current.delete(desktopId);
    const previous = clients.current.get(desktopId);
    clients.current.delete(desktopId);
    previous?.close().catch(() => undefined);
    update(desktopId, {status: '连接中', detail: '正在重新连接…', reconnectFailed: false});
    await connectRef.current(desktop);
  }, [clearReconnect, update]);


  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeGatewayEvents(event => {
      if (event.type !== 'networkChanged') return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (appState.current !== 'active') return;
        for (const desktop of desktopsRef.current) {
          reconnect(desktop.id).catch(() => undefined);
        }
      }, 350);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [reconnect]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', nextState => {
      const previousState = appState.current;
      if (previousState === nextState) return;
      appState.current = nextState;


      const epoch = ++resumeEpoch.current;
      if (nextState !== 'active') {
        // Do not close a healthy native socket just because JS is backgrounded.
        for (const id of reconnectTimers.current.keys()) clearReconnect(id);
        return;
      }
      if (previousState === 'active') return;
      for (const desktop of desktopsRef.current) {
        clearReconnect(desktop.id);
        const client = clients.current.get(desktop.id);
        const generation = connectGenerations.current.get(desktop.id);
        const current = () => resumeEpoch.current === epoch &&
          appState.current === 'active' &&
          desktopsRef.current.some(item => item.id === desktop.id) &&
          connectGenerations.current.get(desktop.id) === generation;
        const restore = async () => {

          // The in-flight attempt owns its handshake deadline. Foreground return
          // must not mistake handshaking for a dead established native socket.
          if (connecting.current.has(desktop.id)) return;
          if (desktop.status === '在线' && client) {
            // A system picker also backgrounds the Activity. Keep a working
            // socket online during the probe so returning uploads are not blocked.
            try {
              const native = await client.nativeState();
              if (!native.connected) throw new Error('remote_native_socket_closed');
              // Pending native writes are not a dead socket. Never interrupt an
              // upload merely because its RPC ping would wait behind the writer.
              if (native.queuedBytes === 0) await client.request('remote.ping', {}, 4_000);
              if (current() && clients.current.get(desktop.id) === client) {
                update(desktop.id, {status: '在线', detail: undefined});
              }
              return;
            } catch (cause) {
              // Application pings share the ordered RPC queue with media. A
              // queued ping timeout is not evidence that native WSS is dead.
              if ((cause as {code?: string})?.code === 'remote_request_timeout' &&
                  current() && clients.current.get(desktop.id) === client) return;
              // Other explicit transport failures resume on a fresh session below.
            }
          }
          if (!current()) return;
          retryCount.current.set(desktop.id, 0);
          lastFailures.current.delete(desktop.id);
          clearReconnect(desktop.id);
          update(desktop.id, {status: '连接中', detail: '正在恢复连接…'});
          await reconnect(desktop.id).catch(() => undefined);
        };
        restore().catch(() => undefined);
      }
    });
    return () => {
      resumeEpoch.current += 1;
      subscription.remove();
    };
  }, [clearReconnect, reconnect, update]);


  useEffect(() => {
    let disposed = false;
    loadDesktopIndex()
      .then(restored => {
        if (disposed) {
          return;
        }
        // Do not discard a profile cache merely because its 30-day use marker
        // elapsed. The next bootstrap compares the Desktop SHA-256 descriptor
        // with the actual local file before any byte request is considered.
        const fresh = restored.map(desktop =>
          !desktop.avatarCache || isAvatarCacheValid(desktop.avatarCache)
            ? desktop
            : {...desktop, avatarCache: undefined},
        );
        if (fresh.some((desktop, index) => desktop.avatarCache !== restored[index].avatarCache)) {
          saveDesktopIndex(fresh).catch(() => undefined);
        }
        for (const desktop of fresh) {
          registerSettingsDesktop(desktop, request).catch(() => undefined);
          registerConversationPreviews(desktop, request);
          registerConversationMediaDesktop(desktop, request);
        }
        const runtime = fresh.map(desktop => ({
          ...desktop,
          status: '离线' as const,
        }));
        replaceDesktops(runtime);
        setDesktopsLoaded(true);
        for (const desktop of fresh) {
          connectRef.current(desktop).catch(() => undefined);
        }
      })
      .catch(error => {
        if (!disposed) {
          replaceDesktops([]);
          setDesktopsLoaded(true);
          console.warn(
            'Remote v2 desktop index unavailable:',
            error instanceof Error ? error.name : 'unknown',
          );
        }
      });
    return () => {
      disposed = true;
    };
  }, [replaceDesktops, request]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (appState.current !== 'active') return;
      for (const desktop of desktopsRef.current) {
        if (desktop.status !== '在线') {
          continue;
        }
        const client = clients.current.get(desktop.id);
        // Native WebSocket ping owns transport liveness. An application-level
        // ping can fail transiently while its socket is still valid; never
        // replace an online E2EE session from this single RPC failure.
        if (client) refreshPath(desktop, client);
        client?.request('remote.ping').catch(() => undefined);
      }
    }, pingEveryMs);
    return () => clearInterval(timer);
  }, [scheduleReconnect, refreshPath]);

  useEffect(
    () => () => {
      for (const timer of reconnectTimers.current.values()) {
        clearTimeout(timer);
      }
      reconnectTimers.current.clear();
      for (const desktopId of clients.current.keys()) {
        connectGenerations.current.set(desktopId, (connectGenerations.current.get(desktopId) || 0) + 1);
      }
      connecting.current.clear();
      const closingClients = [...clients.current.values()];
      clients.current.clear();
      for (const client of closingClients) {
        client.close().catch(() => undefined);
      }
    },
    [],
  );

  const pair = useCallback(
    async (
      payload: PairingPayload,
      pairingCode: string,
      connectionName?: string,
    ): Promise<PairedDesktop> => {
      const desktop = await pairDesktop({
        payload,
        pairingCode,
        deviceInfo: {
          displayName: defaultDeviceName(),
          platform: Platform.OS,
          deviceModel: deviceModel(),
          appVersion: version,
        },
      });
      const name = connectionName?.trim().replace(/\s+/g, ' ').slice(0, 80);
      const namedDesktop = {...desktop, name: name || desktop.name};
      try {
        await mutateIndex(current => [...current.filter(item => item.id !== namedDesktop.id), {...namedDesktop, status: '连接中' as const}]);
      } catch (error) {
        await removeDesktopCredential(desktop.id).catch(() => undefined);
        throw error;
      }
      registerConversationPreviews(namedDesktop, request);
      registerConversationMediaDesktop(namedDesktop, request, false);
      connect(namedDesktop).catch(() => undefined);
      return namedDesktop;
    },
    [connect, mutateIndex, request],
  );

  const rename = useCallback(
    async (desktopId: string, value: string) => {
      const name = value.trim().replace(/\s+/g, ' ').slice(0, 80);
      if (!name) throw new Error('请输入连接名称。');
      await mutateIndex(current => current.map(item => item.id === desktopId ? {...item, name} : item));
    },
    [mutateIndex],
  );

  const updateProfile = useCallback(
    async (
      desktopId: string,
      profile: Pick<PairedDesktop, 'profileName' | 'avatarCache'>,
    ) => {
      await mutateIndex(current => current.map(item => item.id === desktopId ? {...item, ...profile} : item));
    },
    [mutateIndex],
  );


  const updateAvatarCache = useCallback(
    async (desktopId: string, avatarCache: PairedDesktop['avatarCache']) => {
      await mutateIndex(current => current.map(item => item.id === desktopId ? {...item, avatarCache} : item));
    },
    [mutateIndex],
  );


  const remove = useCallback(
    async (desktop: PairedDesktop) => {
      clearReconnect(desktop.id);
      retryCount.current.delete(desktop.id);
      forgetConversationMediaDesktop(desktop.id, request);

      lastFailures.current.delete(desktop.id);
      connectGenerations.current.set(desktop.id, (connectGenerations.current.get(desktop.id) || 0) + 1);
      connecting.current.delete(desktop.id);
      const client = clients.current.get(desktop.id);
      clients.current.delete(desktop.id);
      await client?.close().catch(() => undefined);
      await Promise.all([clearSettings(request, desktop.id), clearConversationPreviews(desktop.id)]);
      await removeDesktopCredential(desktop.id);
      await mutateIndex(current => current.filter(item => item.id !== desktop.id));
    },
    [clearReconnect, mutateIndex, request],
  );

  const requestTracked = useCallback(
    <T,>(
      desktopId: string,
      method: string,
      params: Record<string, unknown> = {},
      timeoutMs?: number,
    ): {requestId: string; response: Promise<T>} => {
      const client = clients.current.get(desktopId);
      if (!client) {
        throw new Error('桌面未连接。');
      }
      return client.requestTracked<T>(method, params, timeoutMs);
    },
    [],
  );


  const subscribeEvents = useCallback(
    (listener: (desktopId: string, event: RemoteEventMessage) => void) => {
      eventListeners.current.add(listener);
      return () => eventListeners.current.delete(listener);
    },
    [],
  );

  return {
    desktops,
    desktopsLoaded,
    pair,
    rename,
    updateProfile,
    updateAvatarCache,
    remove,
    reconnect,
    request,
    requestTracked,
    subscribeEvents,
  };
}

import {smartEndpoint, type PairedDesktop} from '../domain/pairing';
import {openRoute} from './smartConnect';

import {AppState} from 'react-native';

import {createBusinessRouter} from './businessRouter';

import {createSharedReads} from './sharedReads';

import {controlledErrorCode} from './protocol';
import {createResultTransferReader, RESULT_TRANSFER_CAPABILITY} from './resultTransfer';
import {ADAPTIVE_TRANSFER_CAPABILITY} from './adaptiveTransfer';
import {
  GatewayEvent,
  type GatewayState,
  PinnedGateway,
  subscribeGatewayEvents,
  TransportTlsOptions,
} from '../native/PinnedGateway';
import {updatePendingOperations, type DeviceIdentitySecret} from '../services/secureStore';
import {validateDurableOperation} from '../../packages/remote-contract';
import {randomBase64Url} from './crypto';
import {gatewayFailureDetail, localFailureDetail, safeRemoteFailureCode} from './connectionDiagnostics';
import {
  completeSessionHelloKeys,
  createSessionHello,
  SessionAccept,
  SessionHelloState,
} from './session';
import {
  REMOTE_PROTOCOL_VERSION,

  encodeBase64Url,

  stableStringify,
  REMOTE_SOCKET_PATH,
  remoteError,
} from './protocol';

export type RemoteClientStatus =
  | 'idle'
  | 'connecting'
  | 'handshaking'
  | 'online'
  | 'closed';

export type RemoteEventMessage = {
  kind: 'event';
  event: string;
  payload: Record<string, unknown>;
};

export class RemoteRpcError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'RemoteRpcError';
    this.code = code;
  }
}

type PendingRpc = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
  configRead?: boolean;
  uploadRequest?: boolean;
};

type ClientOptions = {
  desktop: PairedDesktop;
  credential: {rootSecret: string};
  identity: DeviceIdentitySecret;
  onStatus?: (status: RemoteClientStatus, detail?: string) => void;
  onEvent?: (event: RemoteEventMessage) => void;
};

export class RemoteClient {
  readonly connectionId = `connection-${randomBase64Url(18)}`;

  private readonly desktop: PairedDesktop;
  private readonly rootSecret: string;
  private readonly identity: DeviceIdentitySecret;
  private readonly onStatus?: ClientOptions['onStatus'];
  private readonly onEvent?: ClientOptions['onEvent'];
  private status: RemoteClientStatus = 'idle';
  private unsubscribe?: () => void;
  private helloState?: SessionHelloState;
  private nativeSession = false;

  private readonly imageTasks = new Map<string, {cancelled: boolean; progress?: (value: any) => void}>();
  private connectResolve?: () => void;
  private connectReject?: (error: Error) => void;
  private connectTimer?: ReturnType<typeof setTimeout>;
  private pending = new Map<string, PendingRpc>();
  // Encryption advances a strict per-session sequence. Native bridge promises
  // may settle out of order, so frame construction and transport submission
  // must share one queue for the lifetime of this client connection.
  private sendQueue: Promise<void> = Promise.resolve();

  private transfers?: ReturnType<typeof createResultTransferReader>;
  private transferEnabled = false;
  private eventQueue: Promise<void> = Promise.resolve();
  private eventGeneration = 0;


  private operationRecoveryTimer?: ReturnType<typeof setInterval>;
  private operationRecoveryRunning = false;

  private readonly submittingOperations = new Set<string>();

  private readonly business = createBusinessRouter((method, params = {}, timeout = 20000, requestId) => this.rawRequestTracked(method, params, timeout, requestId).response, {
    remember: async (id, params, issuedAt) => {await updatePendingOperations(this.desktop.id, items => items.some(item => item.operationId === id) ? items : [...items, {operationId: id, conversationId: typeof params.conversationId === 'string' ? params.conversationId : null, issuedAt}]);},
    settle: async id => {await updatePendingOperations(this.desktop.id, items => items.filter(item => item.operationId !== id));},
  });

  private operationBatchSupported = false;

  private readonly sharedReads = createSharedReads();
  private recoveryCursor = 0;

  private async reconcilePendingOperations(): Promise<void> {
    const generation = this.eventGeneration;
    const current = () => generation === this.eventGeneration && this.status === 'online';
    const stored = await updatePendingOperations(this.desktop.id, items => items);
    const eligible = stored.filter(item => !this.submittingOperations.has(item.operationId));
    if (!eligible.length || !current()) return;
    const offset = this.recoveryCursor % eligible.length;
    const items = [...eligible.slice(offset), ...eligible.slice(0, offset)];
    this.recoveryCursor = (offset + 64) % eligible.length;
    await this.rawRequestTracked('remote.contract.negotiate', {versions: [{major: 1, minor: 1}]}).response;
    const batches: typeof items[] = [];
    const batchSize = this.operationBatchSupported ? 64 : 1;
    for (let i = 0; i < items.length; i += batchSize) batches.push(items.slice(i, i + batchSize));
    let index = 0;
    const settle = async (batch: typeof items, results: Array<{operationId: string; state?: string; terminal?: boolean; code?: string | null; error?: string}>) => {
      if (!current()) return;
      if (results.some(result => !batch.some(item => item.operationId === result.operationId))) throw new Error('remote_contract_invalid');
      const finished = new Map<string, {state: string; code?: string | null}>();
      for (const result of results) {
        const item = batch.find(candidate => candidate.operationId === result.operationId)!;
        if (result.error === 'remote_operation_not_found' && Date.now() - item.issuedAt >= 60000) finished.set(item.operationId, {state: 'unknown'});
        else if (!result.error && result.terminal === true && ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(result.state || '')) finished.set(item.operationId, {state: result.state!, code: result.code});
      }
      if (!finished.size) return;
      await updatePendingOperations(this.desktop.id, itemsNow => current() ? itemsNow.filter(item => !finished.has(item.operationId)) : itemsNow);
      if (current()) for (const item of batch) {
        const result = finished.get(item.operationId);
        if (result) this.onEvent?.({kind: 'event', event: 'remote.operation.recovered', payload: {...item, ...result, terminal: true}});
      }
    };
    const worker = async () => {
      while (current()) {
        const batch = batches[index++];
        if (!batch) return;
        try {
          let results: Array<{operationId: string; state?: string; terminal?: boolean; code?: string | null; error?: string}>;
          if (this.operationBatchSupported) {
            const response = await this.rawRequestTracked<{items: typeof results}>('operation.status.batch', {operationIds: batch.map(item => item.operationId)}).response;
            if (!Array.isArray(response?.items) || response.items.length !== batch.length || new Set(response.items.map(item => item.operationId)).size !== batch.length) throw new Error('remote_contract_invalid');
            results = response.items;
          } else {
            const result = validateDurableOperation(await this.rawRequestTracked('operation.status.get', {operationId: batch[0].operationId}).response);
            results = [result];
          }
          await settle(batch, results);
        } catch (cause) {
          if (!this.operationBatchSupported && (cause as {code?: string})?.code === 'remote_operation_not_found') await settle(batch, [{operationId: batch[0].operationId, error: 'remote_operation_not_found'}]);
          // Isolate a failed batch; never replay or discard its unknown operations.
          if (!current()) return;
        }
      }
    };
    await Promise.all(Array.from({length: Math.min(4, batches.length)}, worker));
  }

  constructor(options: ClientOptions) {
    this.desktop = options.desktop;
    this.rootSecret = options.credential.rootSecret;
    this.identity = options.identity;
    this.onStatus = options.onStatus;
    this.onEvent = options.onEvent;
  }

  private armConnectDeadline(code: string, timeoutMs: number): void {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = setTimeout(() => this.failConnection(new RemoteRpcError(code)), timeoutMs);
  }


  async connect(): Promise<void> {
    if (this.status !== 'idle' && this.status !== 'closed') {
      throw remoteError('remote_client_state_invalid');
    }
    this.cleanup(false);
    this.setStatus('connecting');
    this.unsubscribe = subscribeGatewayEvents(event => this.handleGatewayEvent(event));
    const connected = new Promise<void>((resolve, reject) => {
      this.connectResolve = resolve;
      this.connectReject = reject;
      this.armConnectDeadline('remote_transport_connect_timeout', 15_000);
    });
    try {
      const generation = this.eventGeneration;
      const dial = async () => {
        const smart = this.desktop.endpoint === smartEndpoint(this.desktop.connectId);
        const endpoint = smart
          ? await openRoute(this.connectionId, this.desktop.connectId!, this.rootSecret)
          : this.desktop.endpoint;
        if (generation !== this.eventGeneration) {
          if (smart) PinnedGateway.closeTunnel(this.connectionId);
          return;
        }
        await PinnedGateway.connectSocket({
          connectionId: this.connectionId, endpoint, path: REMOTE_SOCKET_PATH,
          ...(smart ? {tlsMode: 'pinned' as const, certificateFingerprint: this.desktop.certificateFingerprint} : this.tlsOptions()),
        });
      };
      const nativeConnect = dial();
      await Promise.all([nativeConnect, connected]);
    } catch (error) {
      this.failConnection(asError(error));
      throw error;
    }
  }

  async request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 20_000,
  ): Promise<T> {
    if (method === 'local.image.upload') {
      if (this.status !== 'online' || !this.nativeSession) throw remoteError('remote_client_offline');
      const taskId = String(params.taskId || '');
      if (!/^[A-Za-z0-9_-]{16,160}$/.test(taskId) || this.imageTasks.has(taskId) || this.imageTasks.size >= 8) throw remoteError('remote_upload_busy');
      const task = {cancelled: false, progress: typeof params.onProgress === 'function' ? params.onProgress as (value: any) => void : undefined};
      this.imageTasks.set(taskId, task);
      const generation = this.eventGeneration;


      let handle = '';
      try {
        const wrapped = await this.business.prepareNativeTransfer();
        if (task.cancelled || generation !== this.eventGeneration) throw remoteError('remote_upload_cancelled');
        handle = await PinnedGateway.registerImage(this.connectionId, String(params.path || ''), String(params.name || ''), String(params.type || ''));
        if (generation !== this.eventGeneration || this.status !== 'online') throw remoteError('remote_client_closed');
        if (task.cancelled) throw remoteError('remote_upload_cancelled');
        const result = JSON.parse(await PinnedGateway.uploadImage(this.connectionId, handle, taskId, wrapped)) as T;

        return result;
      } catch (error) {
        const code = controlledErrorCode(error);

        throw new RemoteRpcError(code);
      } finally {
        this.imageTasks.delete(taskId);
        if (handle) await PinnedGateway.releaseImage(this.connectionId, handle).catch(() => undefined);
      }
    }
    if (method === 'local.image.cancel') {
      const taskId = String(params.taskId || '');
      const task = this.imageTasks.get(taskId); if (task) task.cancelled = true;
      await PinnedGateway.cancelImage(this.connectionId, taskId);return {ok: true} as T;
    }

    return this.sharedReads.read(method, params, () => this.requestTracked<T>(method, params, timeoutMs).response);
  }

  requestTracked<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 20000): {requestId: string; response: Promise<T>} {
    if (this.status !== 'online' || !this.nativeSession) throw new RemoteRpcError('remote_client_offline');
    const issuedAt = Date.now();
    const requestId = `command-${issuedAt}-${randomBase64Url(18)}`;
    this.submittingOperations.add(requestId);
    const response = (this.business.route(method, params, timeoutMs, requestId, issuedAt) as Promise<T>).finally(() => this.submittingOperations.delete(requestId));
    return {requestId, response};
  }

  private rawRequestTracked<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 20_000,
    suppliedRequestId?: string,
  ): {requestId: string; response: Promise<T>} {
    if (this.status !== 'online' || !this.nativeSession) {
      throw new RemoteRpcError('remote_client_offline');
    }
    const requestId = suppliedRequestId || `request-${randomBase64Url(18)}`;
    const configRead = method === 'conversation.config.get' || method === 'resource.get' && params.resource === 'conversation.config.get';
    const uploadMethod = method === 'transfer.request' ? params.method : method;
    const uploadRequest = typeof uploadMethod === 'string' && ['attachment.begin', 'attachment.chunk', 'attachment.complete'].includes(uploadMethod);
    const deferTimeout = configRead || uploadRequest;
    let startTimeout: (() => void) | undefined;
    const response = new Promise<T>((resolve, reject) => {
      const expire = () => {this.pending.delete(requestId); reject(new RemoteRpcError('remote_request_timeout'));};
      const timer = deferTimeout ? undefined : setTimeout(expire, timeoutMs);
      if (deferTimeout) startTimeout = () => {
        const pending = this.pending.get(requestId);
        if (pending) pending.timer = setTimeout(expire, configRead ? 120000 : timeoutMs);
      };
      this.pending.set(requestId, {
        resolve: value => resolve(value as T),
        reject,
        timer,
        configRead,
        uploadRequest,
      });
    });
    const submit = this.sendQueue
      .catch(() => undefined)
      .then(async () => {
        if (this.status !== 'online' || !this.nativeSession) {
          throw new RemoteRpcError('remote_client_offline');
        }
        const payload = {
          kind: 'request',
          requestId,
          method,
          params,
        };
        startTimeout?.();
        await PinnedGateway.sendPayload(this.connectionId, stableStringify(payload));
      });
    this.sendQueue = submit.catch(() => undefined);
    submit.catch(error => {
      // Local validation failed before encrypt committed a sequence or a frame
      // reached native transport. Reject only this request, keep WSS usable.
      if (['remote_payload_size_invalid', 'remote_canonical_value_invalid', 'remote_send_capacity'].includes((error as {code?: string})?.code || '')) {
        this.rejectPending(requestId, error);
        return;
      }
      const transportError = error instanceof RemoteRpcError && error.code === 'remote_client_offline'
        ? error
        : new RemoteRpcError('remote_transport_error');
      this.rejectPending(requestId, transportError);
      // Encryption consumed a sequence only after this serialized submission
      // began. Never continue on a transport whose delivery is uncertain.
      if (transportError.code === 'remote_transport_error') {
        const nativeCode = (error as {code?: string})?.code;
        this.failConnection(transportError, nativeCode === 'SOCKET_WRITE_TIMEOUT' ? 'transport:write_timeout'
          : nativeCode === 'SOCKET_PONG_TIMEOUT' ? 'transport:pong_timeout' : undefined);
      }
    });
    return {requestId, response};
  }

  get uploading(): boolean {
    if (this.imageTasks.size) return true;
    for (const pending of this.pending.values()) {
      if (pending.uploadRequest) return true;
    }
    return false;
  }

  async nativeState(): Promise<GatewayState> {
    if (this.status !== 'online') return {connected: false, queuedBytes: 0};
    return PinnedGateway.socketState(this.connectionId);
  }


  async close(): Promise<void> {
    this.connectReject?.(new RemoteRpcError('remote_client_closed'));
    this.cleanup(true);
    await PinnedGateway.disconnect(this.connectionId).catch(() => undefined);
  }

  private tlsOptions(): TransportTlsOptions {
    return this.desktop.tlsMode === 'pinned'
      ? {
          tlsMode: 'pinned',
          certificateFingerprint: this.desktop.certificateFingerprint,
        }
      : {tlsMode: 'system'};
  }

  private async handleGatewayEvent(event: GatewayEvent): Promise<void> {
    if (event.connectionId !== this.connectionId || this.status === 'closed') {
      return;
    }


    try {
      if (event.type === 'connected') {

        this.armConnectDeadline('remote_handshake_timeout', 10_000);
        const handshake = createSessionHello({
          rootSecret: this.rootSecret,
          deviceId: this.identity.deviceId,
          desktopId: this.desktop.id,
        });
        this.helloState = handshake.state;
        this.setStatus('handshaking');
        await PinnedGateway.sendText(
          this.connectionId,
          JSON.stringify(handshake.hello),
        );
        return;
      }
      if (event.type === 'uploadProgress') {
        const progress = JSON.parse(event.message || '{}');
        const task = this.imageTasks.get(progress.taskId);
        if (task && !task.cancelled && ['hashing', 'creating', 'waiting_first_ack', 'uploading', 'completing'].includes(progress.stage) && Number.isSafeInteger(progress.bytes) && Number.isSafeInteger(progress.total) && progress.total > 0 && progress.total <= 25 * 1024 * 1024 && progress.bytes >= 0 && progress.bytes <= progress.total) {

          try {task.progress?.(progress);} catch { /* A UI callback cannot close WSS. */ }
        }
        return;
      }

      if (event.type === 'message') {
        await this.handleText(event.message ?? '');
        return;
      }
      if (event.type === 'error' || event.type === 'disconnected') {
        this.failConnection(
          new RemoteRpcError(
            event.type === 'error'
              ? 'remote_transport_error'
              : 'remote_transport_closed',
          ),
          event.failureCode === 'remote_pong_timeout' ? 'transport:pong_timeout' : event.failureCode === 'remote_write_timeout' ? 'transport:write_timeout' : event.failureCode ? `mobile:${safeRemoteFailureCode(event.failureCode)}` : gatewayFailureDetail(event),
        );
      }
    } catch (error) {
      this.failConnection(asError(error));
      await PinnedGateway.disconnect(this.connectionId).catch(() => undefined);
    }
  }

  private async handleText(text: string): Promise<void> {
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw remoteError('remote_socket_message_invalid');
      }
      message = parsed as Record<string, unknown>;
    } catch (error) {
      throw error instanceof Error
        ? error
        : remoteError('remote_socket_message_invalid');
    }

    if (!this.nativeSession) {
      if (!this.helloState) {
        throw remoteError('remote_session_state_invalid');
      }
      const material = completeSessionHelloKeys({
        state: this.helloState,
        accept: message as SessionAccept,
        expectedDeviceId: this.identity.deviceId,
        expectedDesktopId: this.desktop.id,
      });
      this.nativeSession = true;
      this.helloState = undefined;
      try {await PinnedGateway.installSession(this.connectionId, material.sessionId, encodeBase64Url(material.clientToDesktopKey), encodeBase64Url(material.desktopToClientKey));}
      finally {material.clientToDesktopKey.fill(0); material.desktopToClientKey.fill(0);}
      return;
    }

    const payload = message; // Native AEAD/sequence validation completed before this event.
    if (payload.kind === 'response') {
      this.handleResponse(payload);
      return;
    }
    if (payload.kind !== 'event' || typeof payload.event !== 'string') {
      throw remoteError('remote_message_kind_invalid');
    }
    const event: RemoteEventMessage = {
      kind: 'event',
      event: payload.event,
      payload:
        payload.payload &&
        typeof payload.payload === 'object' &&
        !Array.isArray(payload.payload)
          ? (payload.payload as Record<string, unknown>)
          : {},
    };
    if (event.event === 'remote.error') {
      this.failConnection(
        new RemoteRpcError('remote_transport_closed'),
        `server_error:${safeRemoteFailureCode(event.payload.code)}`,
      );
      return;
    }

    if (event.event === 'remote.transfer.ready') {
      if (!this.transferEnabled || !this.transfers) throw remoteError('remote_transfer_not_negotiated');
      this.deliverEvent(event);
      return;
    }

    if (event.event === 'remote.welcome') {
      const protocolVersion = Number(event.payload.protocolVersion);
      if (
        protocolVersion !== REMOTE_PROTOCOL_VERSION ||
        event.payload.desktopId !== this.desktop.id
      ) {
        throw remoteError('remote_welcome_invalid');
      }
      this.business.welcome(event.payload.capabilities);
      this.operationBatchSupported = Array.isArray(event.payload.capabilities) && event.payload.capabilities.includes('operation.status.batch');

      // Internal readiness permits only initialization RPCs. Do not publish
      // online until the transfer contract is ready for business reads.
      this.status = 'online';
      this.armConnectDeadline('remote_initialization_timeout', 8_000);
      if (Array.isArray(event.payload.capabilities) && event.payload.capabilities.includes(RESULT_TRANSFER_CAPABILITY)) {
        const generation = this.eventGeneration;
        this.transferEnabled = true; // The request below explicitly opts in before any ready event can arrive.
        const adaptive = event.payload.capabilities.includes(ADAPTIVE_TRANSFER_CAPABILITY);
        if (adaptive) await PinnedGateway.enableSessionTransfers(this.connectionId);
        this.transfers = createResultTransferReader((method, params) => this.rawRequestTracked(method, params, 20_000).response, adaptive);
        this.rawRequestTracked<{capabilities: string[]}>('remote.transfer.negotiate', {capabilities: [RESULT_TRANSFER_CAPABILITY, ...(adaptive ? [ADAPTIVE_TRANSFER_CAPABILITY] : [])]}, 8_000).response.then(reply => {
          if (generation !== this.eventGeneration || this.status !== 'online') return;
          this.transferEnabled = reply?.capabilities?.includes(RESULT_TRANSFER_CAPABILITY) === true;
          this.finishConnect();
        }).catch(error => {if (generation === this.eventGeneration && this.status === 'online') this.failConnection(asError(error));});
      } else this.finishConnect();

      if (Array.isArray(event.payload.capabilities) && event.payload.capabilities.includes('operation.status.get')) {
        const recover = async () => {
          if (this.operationRecoveryRunning || this.status !== 'online' || AppState.currentState === 'background' || AppState.currentState === 'inactive') return;
          this.operationRecoveryRunning = true;
          try {await this.reconcilePendingOperations();}
          catch {if (this.status === 'online') this.onEvent?.({kind: 'event', event: 'remote.operation.recovery.failed', payload: {}});}
          finally {this.operationRecoveryRunning = false;}
        };
        recover();
        this.operationRecoveryTimer = setInterval(recover, 5000);
      }
    }
    this.deliverEvent(event);
  }

  private deliverEvent(event: RemoteEventMessage): void {
    const generation = this.eventGeneration;
    const reader = this.transfers;
    // Decrypt incoming frames synchronously. Only callback delivery waits for a
    // large event, so chunk RPC replies can never deadlock behind this queue.
    this.eventQueue = this.eventQueue.catch(() => undefined).then(async () => {
      if (generation !== this.eventGeneration) return;
      let delivered = event;
      if (event.event === 'remote.transfer.ready') {
        try {
          const value = await reader!.read(event.payload.transfer) as RemoteEventMessage;
          if (!value || value.kind !== 'event' || typeof value.event !== 'string' ||
              value.event === 'remote.transfer.ready' || !value.payload || typeof value.payload !== 'object' || Array.isArray(value.payload)) throw remoteError('remote_transfer_invalid');
          delivered = value;
        } catch {
          // Existing invalidation path retries authoritative reads silently.
          delivered = {kind: 'event', event: 'conversation.windows.changed', payload: {}};
        }
      }
      if (generation !== this.eventGeneration || this.status !== 'online') return;
      if (['assistant.completed', 'assistant.cancelled', 'assistant.failed', 'conversation.operation.completed', 'conversation.operation.failed', 'conversation.config.result', 'conversation.compact.completed', 'conversation.compact.cancelled', 'conversation.compact.failed'].includes(delivered.event) && typeof delivered.payload.requestId === 'string') {
        try {
          await updatePendingOperations(this.desktop.id, items => generation === this.eventGeneration && this.status === 'online' ? items.filter(item => item.operationId !== delivered.payload.requestId) : items);
        } catch { /* Keep recovery metadata, but never suppress an authoritative UI event. */ }
      }
      if (generation === this.eventGeneration && this.status === 'online') this.onEvent?.(delivered);
    }).catch(() => undefined);
  }

  private rejectPending(requestId: string, error: Error): void {
    const pending = this.pending.get(requestId);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    this.pending.delete(requestId);
    pending.reject(error);
  }


  private handleResponse(payload: Record<string, unknown>): void {
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
    const pending = this.pending.get(requestId);
    if (!pending) {
      return;
    }
    if (!(pending.configRead && payload.ok === true && Object.hasOwn(payload, 'transfer'))) {
      clearTimeout(pending.timer);
      this.pending.delete(requestId);
    }
    if (payload.ok === true) {
      if (Object.hasOwn(payload, 'transfer')) {
        if (!this.transferEnabled || !this.transfers) {pending.reject(remoteError('remote_transfer_not_negotiated')); return;}
        const generation = this.eventGeneration;
        const reader = this.transfers;
        reader.read(payload.transfer).then(value => {
          if (generation !== this.eventGeneration || this.status !== 'online') throw remoteError('remote_client_closed');
          if (pending.configRead) {
            if (this.pending.get(requestId) !== pending) return;
            clearTimeout(pending.timer); this.pending.delete(requestId);
          }
          pending.resolve(value);
        }).catch(error => {
          if (pending.configRead) {clearTimeout(pending.timer); this.pending.delete(requestId);}
          pending.reject(asError(error));
        });
        return;
      }
      pending.resolve(payload.result);
      return;
    }
    const error = payload.error;
    const code =
      error && typeof error === 'object' && !Array.isArray(error)
        ? (error as {code?: unknown}).code
        : undefined;
    pending.reject(
      new RemoteRpcError(
        typeof code === 'string' ? code : 'remote_request_failed',
      ),
    );
  }

  private finishConnect(): void {

    this.setStatus('online');
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = undefined;
    }
    this.connectResolve?.();
    this.connectResolve = undefined;
    this.connectReject = undefined;
  }

  private failConnection(error: Error, detail?: string): void {
    if (this.status === 'closed') return;
    this.connectReject?.(error);
    this.cleanup(false, Object.assign(error, {detail: detail ?? localFailureDetail(error)}));
    this.setStatus('closed', detail ?? localFailureDetail(error));
    PinnedGateway.disconnect(this.connectionId).catch(() => undefined);
  }

  private cleanup(closeStatus: boolean, cause: Error = new RemoteRpcError('remote_client_closed')): void {

    if (this.desktop.endpoint === smartEndpoint(this.desktop.connectId)) PinnedGateway.closeTunnel(this.connectionId);
    this.eventGeneration += 1;
    this.transfers?.close();
    this.transfers = undefined;
    this.transferEnabled = false;
    this.eventQueue = Promise.resolve();

    if (this.operationRecoveryTimer) clearInterval(this.operationRecoveryTimer);
    this.operationRecoveryTimer = undefined;
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = undefined;
    }
    this.connectResolve = undefined;
    this.connectReject = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.helloState = undefined;
    this.nativeSession = false;

    for (const task of this.imageTasks.values()) task.cancelled = true;
    this.imageTasks.clear();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(cause);
    }
    this.pending.clear();
    this.sendQueue = Promise.resolve();
    if (closeStatus) {
      this.setStatus('closed');
    }
  }

  private setStatus(status: RemoteClientStatus, detail?: string): void {
    this.status = status;


    this.onStatus?.(status, detail);
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

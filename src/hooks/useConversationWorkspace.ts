import {peekSettings, storeSettings, hydrateSettings} from '../services/settingsCache';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { DesktopStatus } from '../domain/pairing';
import {
  ConversationListResult,
  ConversationMessagesResult,
  OpenedConversationSession,
  ConversationRequestState,
  ConversationStreamEvent,
  ConversationSummary,
  ConversationTask,
  createRemoteApi,
  RemoteMessage,
  RemoteRequest,
  RemoteTrackedRequest,
} from '../remote/api';
import type { RemoteEventMessage } from '../remote/client';

import {reconcileDesktopMessages} from '../components/conversationTimeline';

import {createConversationMessageRefresh} from './conversationMessageRefresh';

import {createBusinessSession} from '../remote/businessSession';

import {trackCommand} from '../remote/commands';
import {expiredCommandNotice} from '../remote/controlTransferFeedback';

import {completeHistory, readSized} from '../remote/historyRead';
import {mergeLiveToolCalls} from '../remote/toolCalls';
import type {Runtime} from '../../packages/remote-contract';

import {AppState} from 'react-native';
import {createConversationSnapshots} from '../remote/conversationSnapshots';
import {peekConversationPreview, readConversationPreview, removeConversationPreview, storeConversationPreview} from '../services/conversationPreviewCache';

export type ActiveConversationTurn = {
  requestId: string;
  conversationId: string;
  submittedText: string;
  submittedUiMessageId?: string;
  text: string;
  reasoning: string;
  toolCalls?: RemoteMessage['payload']['toolCalls'];
  event: string;
  eventSequence: number;
  terminal: boolean;
  truncated: boolean;
  segmentId?: string;
  streamingUiMessageId?: string;
  previousStreamingUiMessageId?: string;
  historyLoaded?: boolean;
  errorCode?: string;
};

type LocalSend = {id: number; conversationId: string; text: string; state: 'waiting' | 'sending' | 'checking' | 'failed' | 'unknown'; requestId?: string};

const recoveringSendCodes = new Set([
  'remote_client_closed', 'remote_request_timeout', 'remote_transport_closed',
  'remote_transport_error', 'SOCKET_SEND_FAILED', 'SOCKET_UNAVAILABLE',
]);

function historyError(cause: unknown) {
  return recoveringSendCodes.has(errorCode(cause)) || errorCode(cause) === 'remote_all_paired_endpoints_unreachable' || (cause instanceof Error && cause.message === '桌面未连接。')
    ? '' : errorMessage(cause);
}

type SubscribeEvents = (
  listener: (desktopId: string, event: RemoteEventMessage) => void,
) => () => void;

export function useConversationWorkspace({
  desktopId,
  desktopStatus,
  connectionGeneration,
  request,
  requestTracked,
  subscribeEvents,
}: {
  desktopId: string;
  desktopStatus: DesktopStatus;
  connectionGeneration?: number;
  request: RemoteRequest;
  requestTracked: RemoteTrackedRequest;
  subscribeEvents: SubscribeEvents;
}) {
  const api = useMemo(
    () => createRemoteApi({ desktopId, request, requestTracked }),
    [desktopId, request, requestTracked],
  );
  const {business, displayOwners, pendingControlChanges} = useMemo(() => ({
    business: createBusinessSession(desktopId, request),
    // Display memory is scoped to this workspace, never write authority.
    displayOwners: new Map<string, Runtime['control']['owner']>(),
    pendingControlChanges: new Set<string>(),
  }), [desktopId, request]);

  const snapshots = useMemo(() => createConversationSnapshots(16 * 1024 * 1024, 6, desktopId), [desktopId]);
  const appActive = useRef(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  const [authoritativeRuntime, setAuthoritativeRuntime] = useState<Runtime | null>(null);
  const authoritativeRuntimeRef = useRef(authoritativeRuntime);
  authoritativeRuntimeRef.current = authoritativeRuntime;
  const verifiedRuntime = useRef<{runtime: Runtime; connectionGeneration?: number} | null>(null);
  const rememberOwner = useCallback((id: string, owner: Runtime['control']['owner']) => {
    if (owner === 'unknown') return;
    displayOwners.delete(id);
    displayOwners.set(id, owner);
    if (displayOwners.size > 128) displayOwners.delete(displayOwners.keys().next().value!);
  }, [displayOwners]);
  const activeOpen = useRef<{id: string; generation?: number; request: RemoteRequest; desktopId: string} | null>(null);
  const [draftOpeningId, setDraftOpeningId] = useState('');
  const draftOpeningRef = useRef('');
  const setDraftOpening = useCallback((id: string) => {
    draftOpeningRef.current = id;
    setDraftOpeningId(id);
  }, []);
  useEffect(() => {
    business.reset();
    verifiedRuntime.current = null;
    setAuthoritativeRuntime(null);
    const open = activeOpen.current;
    if (open && (open.generation !== connectionGeneration || open.request !== request || open.desktopId !== desktopId || desktopStatus !== '在线')) {
      activeOpen.current = null;
      if (draftOpeningRef.current === open.id) setDraftOpening('');
    }
  }, [business, connectionGeneration, desktopId, desktopStatus, request, setDraftOpening]);

  const [catalog, setCatalog] = useState<ConversationSummary[]>(() => peekSettings<ConversationListResult>(request, desktopId, 'conversation.list', {limit: 100})?.conversations || []);
  useEffect(() => {
    let active = true;
    hydrateSettings(desktopId, request).then(() => {const cached = peekSettings<ConversationListResult>(request, desktopId, 'conversation.list', {limit: 100}); if (active && cached) {setCatalog(cached.conversations); setConfigured(cached.configured); setCatalogPage(cached.page);}}).catch(() => undefined);
    return () => {active = false;};
  }, [desktopId, request]);
  const [catalogPage, setCatalogPage] = useState<
    ConversationListResult['page']
  >({
    limit: 100,
    nextCursor: null,
    hasMore: false,
  });
  const [configured, setConfigured] = useState(true);
  const [selectedConversationId, setSelectedConversationId] = useState('');
  const [messages, setMessages] = useState<RemoteMessage[]>([]);
  const [preview, setPreview] = useState<ConversationMessagesResult | undefined>();
  const liveHistory = useRef(false);

  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const [tasks, setTasks] = useState<ConversationTask[]>([]);
  const [conversationModel, setConversationModel] = useState('');
  const [conversationAssistant, setConversationAssistant] = useState({code: '', name: '', avatarUrl: ''});
  const [openedSessions, setOpenedSessions] = useState<OpenedConversationSession[]>([]);
  const openedSessionsRef = useRef(openedSessions);

  const [openedSessionsDesktop, setOpenedSessionsDesktop] = useState('');
  const [controlledConversationIds, setControlledConversationIds] = useState<string[]>([]);
  const resolvedChoiceEvents = useRef(new Map<string, number>());
  const [pendingChoices, setPendingChoices] = useState<Record<string, {conversationId: string; requestId?: string; questions: Array<{question: string; header: string; options: Array<{label: string; description: string}>}>}>>({});
  const [messagePage, setMessagePage] = useState<
    ConversationMessagesResult['page']
  >({
    pageSize: 50,
    nextBeforeUiOrder: null,
    hasMore: false,
  });
  const messagePageRef = useRef(messagePage);
  messagePageRef.current = messagePage;


  const [localSends, setLocalSends] = useState<LocalSend[]>([]);
  const localSendsRef = useRef<LocalSend[]>([]);
  const nextLocalId = useRef(0);
  const drainingLocalSend = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const deferredOpen = useRef('');
  const commitLocal = useCallback((update: (current: LocalSend[]) => LocalSend[]) => {
    localSendsRef.current = update(localSendsRef.current);
    setLocalSends(localSendsRef.current);
  }, []);

  const [activeTurn, setActiveTurn] = useState<ActiveConversationTurn | null>(
    null,
  );

  const [queuedSends, setQueuedSends] = useState<
    Array<{
      requestId: string;
      conversationId: string;
      text: string;
      position: number;
    }>
  >([]);
  const queuedSendsRef = useRef<
    Array<{
      requestId: string;
      conversationId: string;
      text: string;
      position: number;
    }>
  >([]);
  const commitQueue = useCallback(
    (
      updater:
        | Array<{
            requestId: string;
            conversationId: string;
            text: string;
            position: number;
          }>
        | ((
            current: Array<{
              requestId: string;
              conversationId: string;
              text: string;
              position: number;
            }>,
          ) => Array<{
            requestId: string;
            conversationId: string;
            text: string;
            position: number;
          }>),
    ) => {
      const next =
        typeof updater === 'function'
          ? updater(queuedSendsRef.current)
          : updater;
      queuedSendsRef.current = next;
      setQueuedSends(next);
    },
    [],
  );
  const activeTurnRef = useRef<ActiveConversationTurn | null>(null);
  const streamedRows = useRef(new Map<string, {sequence: number; text: string; reasoning: string; status: string; startTime?: number; toolCalls?: RemoteMessage['payload']['toolCalls']}>());
  const streamRevision = useRef(0);
  const lastStreamAt = useRef(0);
  const streamTerminalPending = useRef(false);
  const missingStreamRows = useRef(new Map<string, number>());
  const applyStreamRows = useCallback((rows: RemoteMessage[]) => rows.map(row => {
    const stream = streamedRows.current.get(row.uiMessageId);
    if (!stream || row.role !== 'assistant') return row;
    const content = row.payload.content;
    const plain = typeof content === 'string' ? content : Array.isArray(content) && content.every(part => part?.type === 'text') ? content.map(part => part.text || '').join('') : null;
    const reasoning = row.payload.reasoningContent || '';
    // A snapshot may already be ahead of the event queue; never roll it back.
    const text = plain !== null && stream.text.startsWith(plain) ? stream.text : null;
    const nextReasoning = stream.reasoning.startsWith(reasoning) ? stream.reasoning : reasoning;
    const status = ['end', 'error', 'cancelled'].includes(row.payload.status) ? row.payload.status : stream.status || row.payload.status;
    if (status === row.payload.status && (text === null || text === plain) && nextReasoning === reasoning &&
        !stream.toolCalls && (!stream.startTime || row.payload.startTime)) return row;
    return {...row, payload: {...row.payload, ...(text !== null ? {content: text} : {}), reasoningContent: nextReasoning,
      ...(row.payload.startTime || stream.startTime ? {startTime: row.payload.startTime || stream.startTime} : {}),
      status, toolCalls: stream.toolCalls ? mergeLiveToolCalls(row.payload.toolCalls, stream.toolCalls) : row.payload.toolCalls}};
  }), []);


  const awaitingSendReceipts = useRef(new Set<string>());
  const settledSendReceipts = useRef(new Set<string>());
  const [creatingConversation, setCreatingConversation] = useState(false);
  const creatingRef = useRef(false);
  const navigationVersion = useRef(0);
  const preserveEmptySelection = useRef(false);

  const creationController = useRef<AbortController | null>(null);
  const closingConversations = useRef(new Map<string, AbortController>());
  const [operationNotice, setOperationNotice] = useState('');
  useEffect(() => {
    creatingRef.current = false;setCreatingConversation(false);setOperationNotice('');
    const closing = closingConversations.current;
    return () => {
      creationController.current?.abort();
      for (const controller of closing.values()) controller.abort();
      closing.clear();
    };
  }, [desktopId]);

  const [catalogLoading, setCatalogLoading] = useState(false);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {streamedRows.current.clear(); missingStreamRows.current.clear(); streamRevision.current++; lastStreamAt.current = 0; streamTerminalPending.current = false;}, [connectionGeneration, desktopId, desktopStatus, selectedConversationId]);
  const scopeRef = useRef({ desktopId, desktopStatus, connectionGeneration, selectedConversationId, request });
  scopeRef.current = { desktopId, desktopStatus, connectionGeneration, selectedConversationId, request };
  const catalogEpoch = useRef(0);
  const messageEpoch = useRef(0);

  // Confirmed deletions remain hidden for this selected transcript, including
  // any stale in-flight refresh or older page. Cleared on conversation change.
  const deletedUiMessageIdsRef = useRef(new Set<string>());

  const missingConversationIds = useRef(new Set<string>());

  // An opened Desktop window might not appear in the current catalog page.
  // Keep only its safe display title while Mobile opens/reads the target; this
  // is UI state, not a Desktop path or a claim of write control.
  const selectedOpenedTitleRef = useRef('');

  const commitTurn = useCallback(
    (
      updater:
        | ActiveConversationTurn
        | null
        | ((
            current: ActiveConversationTurn | null,
          ) => ActiveConversationTurn | null),
      publish = true,
    ) => {
      const next =
        typeof updater === 'function'
          ? updater(activeTurnRef.current)
          : updater;
      // Publish segment boundaries immediately, without publishing every token.
      const changedRow = next?.streamingUiMessageId !== activeTurnRef.current?.streamingUiMessageId;
      activeTurnRef.current = next;
      if (publish || changedRow) setActiveTurn(next);
    },
    [],
  );

  const forgetMissingConversation = useCallback((conversationId: string) => {

    snapshots.remove(conversationId);
    displayOwners.delete(conversationId);
    removeConversationPreview(request, desktopId, conversationId);
    missingConversationIds.current.add(conversationId);
    openedSessionsRef.current = openedSessionsRef.current.filter(item => item.conversationId !== conversationId);
    business.invalidate(conversationId);
    catalogEpoch.current += 1;
    setCatalogLoading(false);
    setCatalog(current => current.filter(item => item.conversationId !== conversationId));
    setOpenedSessions(current => current.filter(item => item.conversationId !== conversationId));
    setControlledConversationIds(current => current.filter(item => item !== conversationId));
    commitLocal(current => current.map(item => item.conversationId === conversationId ? {...item, state: 'failed'} : item));
    commitQueue(current => current.filter(item => item.conversationId !== conversationId));
    commitTurn(current => current?.conversationId === conversationId ? null : current);
    if (scopeRef.current.selectedConversationId === conversationId) {
      messageEpoch.current += 1;
      scopeRef.current.selectedConversationId = '';
      selectedOpenedTitleRef.current = '';
      setDraftOpening('');
      messagesRef.current = [];
      navigationVersion.current += 1; preserveEmptySelection.current = true;

      setSelectedConversationId(''); setPreview(undefined); setMessages([]); setMessagesLoading(false);
      setTasks([]); setConversationModel(''); setConversationAssistant({code: '', name: '', avatarUrl: ''});
      setPendingChoices({}); setAuthoritativeRuntime(null);
      setMessagePage({pageSize: 50, nextBeforeUiOrder: null, hasMore: false});
    }
  }, [business, commitLocal, commitQueue, commitTurn, desktopId, displayOwners, request, setDraftOpening, snapshots]);


  const readCatalog = useCallback(async () => {
    if (desktopStatus !== '在线' || !appActive.current) return;
    const epoch = ++catalogEpoch.current;
    const isCurrent = () =>
      mounted.current && epoch === catalogEpoch.current &&
      scopeRef.current.desktopId === desktopId && scopeRef.current.request === request &&
      scopeRef.current.connectionGeneration === connectionGeneration && scopeRef.current.desktopStatus === '在线';
    setCatalogLoading(true);
    setError('');
    try {
      const result = await api.listConversations(100);
      if (!isCurrent()) return;
      setConfigured(result.configured);
      result.conversations = result.conversations.filter(item => !missingConversationIds.current.has(item.conversationId));
      storeSettings(request, desktopId, 'conversation.list', {limit: 100}, {...result, conversations: result.conversations.map(item => ({...item, window: null})), windows: []});
      setCatalog(result.conversations);
      setCatalogPage(result.page);
      setSelectedConversationId(current => {
        if (!current && preserveEmptySelection.current) return '';

        if (
          current &&
          (result.conversations.some(item => item.conversationId === current) ||
            !!selectedOpenedTitleRef.current)
        ) {
          return current;
        }
        return (
          result.conversations.find(item => item.readable)?.conversationId ?? ''
        );
      });
    } catch (cause) {
      if (isCurrent()) setError(historyError(cause));
    } finally {
      if (isCurrent()) setCatalogLoading(false);
    }
  }, [api, connectionGeneration, desktopId, desktopStatus, request]);

  const catalogRefresh = useMemo(() => createConversationMessageRefresh(readCatalog), [readCatalog]);
  const refreshCatalog = useCallback(() => catalogRefresh.request(desktopId), [catalogRefresh, desktopId]);
  useEffect(() => () => catalogRefresh.cancel(), [catalogRefresh]);


  const loadMoreCatalog = useCallback(async () => {
    if (!catalogPage.hasMore || !catalogPage.nextCursor || catalogLoading)
      return;
    setCatalogLoading(true);
    try {
      const result = await api.listConversations(
        catalogPage.limit,
        catalogPage.nextCursor,
      );
      setCatalog(current =>
        mergeById(current, result.conversations, 'conversationId').filter(item => !missingConversationIds.current.has(item.conversationId)),
      );
      setCatalogPage(result.page);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setCatalogLoading(false);
    }
  }, [api, catalogLoading, catalogPage]);

  const readMessages = useCallback(
    async (conversationId: string) => {
      if (!conversationId || desktopStatus !== '在线' || !appActive.current) return;
      const epoch = ++messageEpoch.current;
      const requestedTurn = activeTurnRef.current;
      const initialStreamRevision = streamRevision.current;
      const isCurrent = () =>
        mounted.current && epoch === messageEpoch.current &&
        scopeRef.current.desktopId === desktopId && scopeRef.current.request === request &&
        scopeRef.current.connectionGeneration === connectionGeneration && scopeRef.current.desktopStatus === '在线' &&
        scopeRef.current.selectedConversationId === conversationId;
      setMessagesLoading(true);
      setError('');
      try {
        const publish = (result: ConversationMessagesResult) => {
          if (!isCurrent() || result.conversation.conversationId !== conversationId) return;
          liveHistory.current = true;
          setPreview(undefined);
          const incoming = result.messages.filter(message => !deletedUiMessageIdsRef.current.has(message.uiMessageId));
          const firstOrder = incoming[0]?.order;
          const older = result.page.hasMore && firstOrder !== undefined
            ? messagesRef.current.filter(message => message.order < firstOrder && message.order >= (result.page.visibleFromUiOrder || 0) && !deletedUiMessageIdsRef.current.has(message.uiMessageId)) : [];
          const next = reconcileDesktopMessages(messagesRef.current, applyStreamRows([...older, ...incoming]));
          messagesRef.current = next;
          setMessages(next);
          setTasks(Array.isArray(result.tasks) ? result.tasks : []);
          setConversationModel(typeof result.conversation.model === 'string' ? result.conversation.model : '');
          setConversationAssistant({code: result.conversation.assistant?.code || '', name: result.conversation.assistant?.name || '', avatarUrl: result.conversation.assistant?.avatarUrl || ''});
        };
        const options = {onPage: publish, isCurrent, previousPage: snapshots.get(conversationId)};
        const view = await business.read(conversationId, 50, options);
        const result = view?.page || await completeHistory(await readSized(size => api.listMessages(conversationId, {pageSize: size}), 50), params => request(desktopId, 'conversation.history.payload.get', params), options);
        if (!isCurrent()) return;
        liveHistory.current = true;
        setPreview(undefined);
        verifiedRuntime.current = view ? {runtime: view.runtime, connectionGeneration} : null;
        setAuthoritativeRuntime(view?.runtime || null);
        if (view && draftOpeningRef.current !== conversationId) rememberOwner(conversationId, view.runtime.control.owner);
        const operationId = view?.runtime.execution.operationId;
        if (operationId && view?.runtime.control.canWrite && activeTurnRef.current?.requestId !== operationId) {
          commitTurn({requestId: operationId, conversationId, submittedText: '', text: '', reasoning: '', event: 'conversation.command.accepted', eventSequence: 0, terminal: false, truncated: false});
        }


        if (view) setPendingChoices(Object.fromEntries(view.runtime.pendingChoices
          .filter(choice => !(operationId && activeTurnRef.current?.requestId === operationId && activeTurnRef.current.terminal) &&
            !resolvedChoiceEvents.current.has(JSON.stringify([conversationId, operationId || '', choice.toolCallId])))
          .map(choice => [choice.toolCallId, {
            conversationId, requestId: operationId || undefined,
            questions: choice.questions as Array<{question: string; header: string; options: Array<{label: string; description: string}>}>,
          }])));
        // A confirmed deletion stays hidden for this selected transcript so a
        // stale in-flight list response cannot visibly resurrect its card.
        const incoming = result.messages.filter(message => !deletedUiMessageIdsRef.current.has(message.uiMessageId));
        // Reload the latest page without discarding already loaded older
        // pages or resetting the pagination cursor back into the loaded range.
        const firstOrder = incoming[0]?.order;
        const older = result.page.hasMore && firstOrder !== undefined
          ? messagesRef.current.filter(message => message.order < firstOrder && message.order >= (result.page.visibleFromUiOrder || 0) && !deletedUiMessageIdsRef.current.has(message.uiMessageId))
          : [];
        const nextMessages = reconcileDesktopMessages(messagesRef.current, applyStreamRows([...older, ...incoming]));
        messagesRef.current = nextMessages;
        setMessages(nextMessages);

        snapshots.put({...result, messages: nextMessages});
        storeConversationPreview(request, desktopId, {...result, messages: incoming});
        if ((requestedTurn?.terminal || streamTerminalPending.current) && initialStreamRevision === streamRevision.current) {streamedRows.current.clear(); missingStreamRows.current.clear(); streamTerminalPending.current = false;}
        setTasks(Array.isArray(result.tasks) ? result.tasks : []);
        setConversationModel(typeof result.conversation?.model === 'string' ? result.conversation.model : '');
        setConversationAssistant({
          code: typeof result.conversation?.assistant?.code === 'string' ? result.conversation.assistant.code : '',
          name: typeof result.conversation?.assistant?.name === 'string' ? result.conversation.assistant.name : '',
          avatarUrl: typeof result.conversation?.assistant?.avatarUrl === 'string' ? result.conversation.assistant.avatarUrl : '',
        });
        setMessagePage(older.length && (result.page.visibleFromUiOrder || 0) === (messagePageRef.current.visibleFromUiOrder || 0) ? {...result.page,
          hasMore: messagePageRef.current.hasMore,
          nextBeforeUiOrder: messagePageRef.current.nextBeforeUiOrder,
        } : result.page);
        commitTurn(current => {
          if (
            !current ||
            current.conversationId !== conversationId ||
            (requestedTurn && current.requestId !== requestedTurn.requestId)
          ) return current;
          return current.terminal && requestedTurn?.terminal
            ? {...current, historyLoaded: true}
            : current;
        });
      } catch (cause) {
        if (isCurrent()) {
          if (errorCode(cause) === 'remote_conversation_not_found') {
            forgetMissingConversation(conversationId); setError('会话已不存在'); return;
          }

          // Keep history, but never treat a failed new-protocol read as fresh
          // permission. The next successful snapshot restores writability.
          if (business.usesView()) {
            business.invalidate(conversationId);
            verifiedRuntime.current = null;
            setAuthoritativeRuntime(current => current?.conversationId === conversationId ? {...current, execution: {...current.execution, state: 'recovering'}, control: {...current.control, canWrite: false}} : current);
          }
          setError(historyError(cause));
        }
      } finally {
        if (isCurrent()) setMessagesLoading(false);
      }
    },
    [api, applyStreamRows, business, commitTurn, connectionGeneration, desktopId, desktopStatus, forgetMissingConversation, rememberOwner, request, snapshots],
  );

  const messageRefresh = useMemo(() => createConversationMessageRefresh(readMessages), [readMessages]);
  const loadMessages = useCallback((conversationId: string) => messageRefresh.request(conversationId), [messageRefresh]);

  useEffect(() => {
    if (desktopStatus !== '在线' || !selectedConversationId) return;
    let active = true;
    let running = false;
    const synchronize = async () => {
      if (running || !active || !appActive.current) return;
      running = true;
      try {
        // A tool-only delta can precede the save of its UI row. If the first
        // read missed it, there may be no second token to trigger another read.
        const turn = activeTurnRef.current;
        const id = turn?.conversationId === selectedConversationId && !turn.terminal ? turn.streamingUiMessageId : undefined;
        const missingAt = id ? missingStreamRows.current.get(id) : undefined;
        const retryMissing = missingAt !== undefined && Date.now() - missingAt < 15_000 &&
          !messagesRef.current.some(row => row.uiMessageId === id);
        if (retryMissing || (Date.now() - lastStreamAt.current > 2500 && await business.dirty(selectedConversationId))) {
          if (active && appActive.current) await loadMessages(selectedConversationId);
        }
      } catch (cause) {if (active) {
        if (errorCode(cause) === 'remote_conversation_not_found') {forgetMissingConversation(selectedConversationId); setError('会话已不存在'); return;}
        business.invalidate(selectedConversationId);
        verifiedRuntime.current = null;
        setAuthoritativeRuntime(current => current?.conversationId === selectedConversationId ? {...current, execution: {...current.execution, state: 'recovering'}, control: {...current.control, canWrite: false}} : current);
        setError(historyError(cause));
      }}
      finally {running = false;}
    };
    const timer = setInterval(synchronize, 2500);
    return () => {active = false; clearInterval(timer);};
  }, [business, desktopStatus, forgetMissingConversation, loadMessages, selectedConversationId]);
  useEffect(() => () => {
    messageEpoch.current += 1;
    messageRefresh.cancel();
  }, [messageRefresh]);


  const olderReadRunning = useRef(false);

  const loadOlderMessages = useCallback(async () => {
    if (
      !appActive.current ||

      !selectedConversationId ||
      !messagePage.hasMore ||
      messagePage.nextBeforeUiOrder == null ||
      olderReadRunning.current || messagesLoading
    ) {
      return;
    }
    const epoch = ++messageEpoch.current;
    const isCurrent = () =>
      epoch === messageEpoch.current &&
      scopeRef.current.desktopId === desktopId &&
      scopeRef.current.selectedConversationId === selectedConversationId;
    olderReadRunning.current = true;
    setMessagesLoading(true);
    try {
      const result = await completeHistory(await readSized(size => api.listMessages(selectedConversationId, {
        pageSize: size,
        beforeUiOrder: messagePage.nextBeforeUiOrder ?? undefined,
      }), messagePage.pageSize), params => request(desktopId, 'conversation.history.payload.get', params), {isCurrent, previousPage: snapshots.get(selectedConversationId)});
      if (!isCurrent()) return;
      const visibleIncoming = result.messages.filter(message => !deletedUiMessageIdsRef.current.has(message.uiMessageId));
      const merged = mergeById(visibleIncoming, messagesRef.current, 'uiMessageId')
        .filter(message => !deletedUiMessageIdsRef.current.has(message.uiMessageId))
        .sort((left, right) => left.order - right.order);
      messagesRef.current = merged;
      setMessages(merged);
      snapshots.put({...result, messages: merged});
      setMessagePage(result.page);
    } catch (cause) {
      if (isCurrent()) {
        if (errorCode(cause) === 'remote_conversation_not_found') forgetMissingConversation(selectedConversationId);
        setError(errorMessage(cause));
      }
    } finally {
      olderReadRunning.current = false;
      if (isCurrent()) setMessagesLoading(false);
    }
  }, [api, desktopId, forgetMissingConversation, messagePage, messagesLoading, request, selectedConversationId, snapshots]);

  const openedEpoch = useRef(0);
  const refreshOpenedSessions = useCallback(async () => {
    if (desktopStatus !== '在线' || !appActive.current) return;
    const epoch = ++openedEpoch.current;
    const generation = scopeRef.current.connectionGeneration;
    try {
      const result = await api.listOpenedSessions();
      if (!mounted.current || epoch !== openedEpoch.current || scopeRef.current.desktopId !== desktopId ||
        scopeRef.current.request !== request || scopeRef.current.connectionGeneration !== generation || scopeRef.current.desktopStatus !== '在线') return;
      const sessions = (result.sessions || []).filter(item => !missingConversationIds.current.has(item.conversationId));
      openedSessionsRef.current = sessions;
      for (const item of sessions) {
        if (draftOpeningRef.current !== item.conversationId && authoritativeRuntimeRef.current?.conversationId !== item.conversationId) {
          rememberOwner(item.conversationId, openedOwner(item));
        }
      }
      setOpenedSessions(sessions);

      setOpenedSessionsDesktop(desktopId);
      setControlledConversationIds(sessions
        .filter(item => item.controlledByThisDevice)
        .map(item => item.conversationId));
    } catch {
      // Window ownership is advisory UI state; message reads remain available.
    }
  }, [api, desktopId, desktopStatus, rememberOwner, request]);

  const resetSelectedRuntime = useCallback(() => {
    messageEpoch.current += 1;
    messageRefresh.cancel();
    verifiedRuntime.current = null;
    authoritativeRuntimeRef.current = null;
    setAuthoritativeRuntime(null);
  }, [messageRefresh]);

  const changeControl = useCallback(async (conversationId: string, mobile: boolean): Promise<boolean | undefined> => {
    if (!conversationId) return;
    const generation = scopeRef.current.connectionGeneration;
    const pendingKey = `${generation ?? 0}:${conversationId}`;
    if (pendingControlChanges.has(pendingKey)) return;
    const navigation = navigationVersion.current;
    const isCurrent = () => mounted.current && scopeRef.current.desktopId === desktopId && scopeRef.current.request === request &&
      scopeRef.current.connectionGeneration === generation && scopeRef.current.desktopStatus === '在线';
    const sameView = () => isCurrent() && navigationVersion.current === navigation;
    pendingControlChanges.add(pendingKey);
    try {
      const result = await (mobile ? api.takeover(conversationId) : api.handoff(conversationId));
      if (!isCurrent()) return;
      if (result?.ok !== true || result.conversationId !== conversationId || result.mobileControlled !== mobile) {
        throw Object.assign(new Error('remote_control_transfer_failed'), {code: 'remote_control_transfer_failed'});
      }
      openedEpoch.current += 1; // Invalidate any opened-list read made before the transfer.
      if (sameView() && !missingConversationIds.current.has(conversationId)) {
        rememberOwner(conversationId, mobile ? 'this_device' : 'desktop');
        // Final Desktop receipt updates display only. Do not grant write authority via this list.
        const updateSession = (item: OpenedConversationSession) => item.conversationId === conversationId
          ? {...item, mobileControlled: mobile, controlledByThisDevice: mobile}
          : item;
        openedSessionsRef.current = openedSessionsRef.current.map(updateSession);
        setOpenedSessions(current => current.map(updateSession));
      }
      if (!mobile) setControlledConversationIds(current => current.filter(id => id !== conversationId));

      if (scopeRef.current.selectedConversationId === conversationId) {
        if (activeOpen.current?.id === conversationId) activeOpen.current = null;
        if (draftOpeningRef.current === conversationId) setDraftOpening('');
        business.invalidate(conversationId);
        resetSelectedRuntime();
        // Fresh runtime or a legacy authoritative list still gates editing/sending.
        loadMessages(conversationId).catch(() => undefined);
      }
      // Slow or failed refreshes must not hold up Desktop's confirmed result.
      refreshOpenedSessions().catch(() => undefined);
      refreshCatalog().catch(() => undefined);
      return sameView() && !missingConversationIds.current.has(conversationId) ? true : undefined;
    } catch (cause) {
      if (sameView()) throw cause;
      return;
    } finally {
      pendingControlChanges.delete(pendingKey);
    }
  }, [api, business, desktopId, loadMessages, pendingControlChanges, refreshCatalog, refreshOpenedSessions, rememberOwner, request, resetSelectedRuntime, setDraftOpening]);
  const takeoverConversation = useCallback((id: string) => changeControl(id, true), [changeControl]);
  const handoffConversation = useCallback((id: string) => changeControl(id, false), [changeControl]);

  const canControlConversation = useCallback((conversationId: string) => {
    if (conversationId === draftOpeningId) return false;
    return business.usesView() && conversationId === selectedConversationId
      ? authoritativeRuntime?.conversationId === conversationId && authoritativeRuntime.control.canWrite
      : controlledConversationIds.includes(conversationId);
  }, [authoritativeRuntime, business, controlledConversationIds, draftOpeningId, selectedConversationId]);


  const releaseConversation = useCallback((conversationId: string) => {
    if (!conversationId || scopeRef.current.desktopStatus !== '在线') return;
    api.release(conversationId).catch(() => undefined);
  }, [api]);

  const openSelectedConversation = useCallback((conversationId: string) => {
    const opening = {id: conversationId, generation: scopeRef.current.connectionGeneration, request, desktopId};
    activeOpen.current = opening;
    const navigation = navigationVersion.current;
    const stillSelected = () => mounted.current && activeOpen.current === opening && scopeRef.current.request === request &&
      scopeRef.current.desktopId === desktopId && scopeRef.current.connectionGeneration === opening.generation &&
      scopeRef.current.desktopStatus === '在线' && scopeRef.current.selectedConversationId === conversationId &&
      navigationVersion.current === navigation;
    return api.openConversation(conversationId).then(result => {
      if (!stillSelected() || missingConversationIds.current.has(conversationId)) return;
      if (result?.conversationId && result.conversationId !== conversationId) return;
      if (result?.mobileControlled === true || result?.observingDesktop === true) {
        openedEpoch.current += 1;
        rememberOwner(conversationId, result.mobileControlled ? 'this_device' : 'desktop');
      }
      if (result?.mobileControlled === true) setControlledConversationIds(current => [...new Set([...current, conversationId])]);
      else if (result?.mobileControlled === false) setControlledConversationIds(current => current.filter(id => id !== conversationId));
      if (draftOpeningRef.current === conversationId) {
        // Retire any read started before Desktop completed the open. It may
        // have captured the transitional unowned/desktop writer.
        resetSelectedRuntime();
        setDraftOpening('');
        loadMessages(conversationId).catch(() => undefined);
      }
      refreshOpenedSessions().catch(() => undefined);
    }).catch(cause => {
      if (!stillSelected()) return;
      if (draftOpeningRef.current === conversationId || errorCode(cause) === 'remote_conversation_controlled_by_other_device') {
        const owner = authoritativeRuntimeRef.current?.conversationId === conversationId && authoritativeRuntimeRef.current.control.owner;
        if (errorCode(cause) === 'remote_conversation_controlled_by_other_device') rememberOwner(conversationId, 'other_device');
        else if (owner && owner !== 'this_device') rememberOwner(conversationId, owner);
        setControlledConversationIds(current => current.filter(id => id !== conversationId));
        resetSelectedRuntime();
        setMessagesLoading(false);
        setDraftOpening('');
      }
      if (errorCode(cause) === 'remote_conversation_not_found') forgetMissingConversation(conversationId);
      setError(historyError(cause));
    }).finally(() => {if (activeOpen.current === opening) activeOpen.current = null;});
  }, [api, desktopId, forgetMissingConversation, loadMessages, refreshOpenedSessions, rememberOwner, request, resetSelectedRuntime, setDraftOpening]);

  useEffect(() => {
    const id = deferredOpen.current;
    if (!id || id !== selectedConversationId || desktopStatus !== '在线') return;
    deferredOpen.current = '';
    openSelectedConversation(id).then(() => {
      if (mounted.current && scopeRef.current.selectedConversationId === id &&
        scopeRef.current.connectionGeneration === connectionGeneration && scopeRef.current.desktopStatus === '在线') loadMessages(id).catch(() => undefined);
    });
  }, [connectionGeneration, desktopStatus, loadMessages, openSelectedConversation, selectedConversationId]);

  const selectConversation = useCallback((conversationId: string, openedTitle = '', entry: 'saved' | 'opened' | 'created' = 'saved') => {
    // Re-selecting the current conversation must preserve its live view and draft.
    const reselecting = Boolean(conversationId && scopeRef.current.selectedConversationId === conversationId);
    navigationVersion.current += 1;
    preserveEmptySelection.current = true;

    selectedOpenedTitleRef.current = openedTitle;
    const previousConversationId = scopeRef.current.selectedConversationId;
    if (previousConversationId && previousConversationId !== conversationId) {
      releaseConversation(previousConversationId);
    }
    deferredOpen.current = desktopStatus === '在线' ? '' : conversationId;
    const listed = openedSessionsRef.current.find(item => item.conversationId === conversationId);
    const known = displayOwners.get(conversationId) ?? openedOwner(listed);
    // Catalog hydration may preselect an ID without opening its writer.
    if (!reselecting || draftOpeningRef.current !== conversationId) {
      setDraftOpening(conversationId && (entry === 'created' ||
        entry === 'saved' && !listed && known !== 'desktop' && known !== 'other_device') ? conversationId : '');
    }
    if (reselecting) {
      if (desktopStatus === '在线') openSelectedConversation(conversationId);
      return;
    }
    messageEpoch.current += 1;
    messageRefresh.cancel();
    verifiedRuntime.current = null;
    deletedUiMessageIdsRef.current.clear();
    scopeRef.current.selectedConversationId = conversationId;
    const cached = snapshots.get(conversationId);
    liveHistory.current = Boolean(cached);
    setPreview(cached ? undefined : peekConversationPreview(request, desktopId, conversationId));
    messagesRef.current = cached?.messages || [];
    setMessages(messagesRef.current);
    setTasks(cached?.tasks || []);
    setConversationModel(cached?.conversation.model || '');
    setConversationAssistant({code: cached?.conversation.assistant?.code || '', name: cached?.conversation.assistant?.name || '', avatarUrl: cached?.conversation.assistant?.avatarUrl || ''});
    setAuthoritativeRuntime(null);
    setPendingChoices({});
    setMessagePage(cached?.page || {pageSize: 50, nextBeforeUiOrder: null, hasMore: false});
    setSelectedConversationId(conversationId);
    if (conversationId && desktopStatus === '在线') openSelectedConversation(conversationId);
  }, [desktopId, desktopStatus, displayOwners, messageRefresh, openSelectedConversation, releaseConversation, request, setDraftOpening, snapshots]);

  const createConversation = useCallback(
    async (promptCode: string, onCreated?: (conversationId: string) => void) => {
      if (creatingRef.current) throw new Error('正在创建会话，请勿重复点击。');
      if (desktopStatus !== '在线')
        throw new Error('请等待 Desktop 在线后新建会话。');
      creatingRef.current = true;
      setCreatingConversation(true);
      const controller = new AbortController(); creationController.current = controller;
      const version = ++navigationVersion.current;
      preserveEmptySelection.current = true;
      releaseConversation(scopeRef.current.selectedConversationId);
      messageEpoch.current += 1; messageRefresh.cancel();
      scopeRef.current.selectedConversationId = ''; selectedOpenedTitleRef.current = '';
      setDraftOpening('');
      messagesRef.current = []; setMessages([]); setTasks([]); setSelectedConversationId('');
      setConversationModel(''); setConversationAssistant({code: '', name: '', avatarUrl: ''});
      setAuthoritativeRuntime(null); setPendingChoices({});
      setMessagePage({pageSize: 50, nextBeforeUiOrder: null, hasMore: false});
      try {
        const admitted = trackCommand({desktopId, tracked: api.createConversation(promptCode), request, signal: controller.signal, keepTracking: true});
        // Return after the Desktop has durably accepted this write. Do not wait
        // for hidden-window/Renderer readiness on the click path.
        await admitted.admitted;
        if (controller.signal.aborted || scopeRef.current.desktopId !== desktopId) return;
        setError('');
        setOperationNotice('正在创建会话…');
        admitted.completion.then(state => {
          const result = state.result as {conversationId: string; title: string; promptCode: string};
          if (!result?.conversationId || typeof result.title !== 'string') throw new Error('创建会话结果无效。');
          if (controller.signal.aborted || scopeRef.current.desktopId !== desktopId) return;
          catalogEpoch.current += 1; setCatalogLoading(false);
          const now = new Date().toISOString();
          const created: ConversationSummary = {conversationId: result.conversationId, title: result.title, format: 'sqlite', revision: 0,
            createdAt: now, updatedAt: now, byteSize: 0, project: null, readable: true, migrationRequired: false, window: null};
          setCatalog(current => mergeById([created], current.filter(item => item.conversationId !== result.conversationId), 'conversationId'));
          rememberOwner(result.conversationId, 'this_device');
          setControlledConversationIds(current => [...new Set([...current, result.conversationId])]);
          setConfigured(true);
          if (navigationVersion.current === version) {
            selectConversation(result.conversationId, result.title, 'created');
            onCreated?.(result.conversationId);
          }
        }).catch(cause => {
          if (!controller.signal.aborted && scopeRef.current.desktopId === desktopId) setError(errorMessage(cause));
        }).finally(() => {
          if (creationController.current !== controller) return;
          creationController.current = null; creatingRef.current = false;
          if (!controller.signal.aborted) {setCreatingConversation(false);setOperationNotice('');}
        });
      } catch (cause) {
        if (controller.signal.aborted || creationController.current !== controller) return;
        creationController.current = null;
        creatingRef.current = false;
        setCreatingConversation(false);
        if (scopeRef.current.desktopId === desktopId) setError(errorMessage(cause));
        throw cause;
      }
    },
    [api, desktopId, desktopStatus, messageRefresh, releaseConversation, rememberOwner, request, selectConversation, setDraftOpening],
  );

  const applyRequestState = useCallback(
    (state: ConversationRequestState) => {
      let missedProgress = false;
      commitTurn(current => {
        if (!current || current.requestId !== state.requestId || current.terminal) return current;
        if (state.eventSequence < current.eventSequence) return current;
        missedProgress = state.eventSequence > current.eventSequence;
        const changedSegment = Boolean(state.segmentId && state.segmentId !== current.segmentId);
        return {
          ...current,
          conversationId: state.conversationId,
          text: state.text,
          reasoning: state.reasoning,
          toolCalls: state.toolCalls,
          segmentId: state.segmentId || current.segmentId,
          streamingUiMessageId: changedSegment ? undefined : current.streamingUiMessageId,
          previousStreamingUiMessageId: changedSegment && current.streamingUiMessageId
            ? current.streamingUiMessageId : current.previousStreamingUiMessageId,
          event: state.event,
          eventSequence: Math.max(current.eventSequence, state.eventSequence),
          terminal: state.terminal,
          truncated: state.truncated,
          errorCode:
            (state.event === 'assistant.failed' ||
              state.event === 'conversation.operation.failed') &&
            typeof state.result?.code === 'string'
              ? state.result.code
              : current.errorCode,
        };
      });
      if (state.terminal) {
        if (scopeRef.current.selectedConversationId === state.conversationId) {
          loadMessages(state.conversationId).catch(() => undefined);
        }
        refreshCatalog().catch(() => undefined);
        refreshOpenedSessions().catch(() => undefined);
      } else if (missedProgress && scopeRef.current.selectedConversationId === state.conversationId) {
        // Progress receipts carry no UI identity. Catch up from the Desktop page,
        // not by attaching their tools to the previous assistant bubble.
        messageRefresh.request(state.conversationId, false).catch(() => undefined);
      }
    },
    [commitTurn, loadMessages, messageRefresh, refreshCatalog, refreshOpenedSessions],
  );

  // A background->foreground transition can reuse the same connection. Retire
  // old reads in either case so they cannot block or overwrite a fresh check.
  const recoveryInFlight = useRef<symbol | null>(null);
  const queueInFlight = useRef<symbol | null>(null);
  const recoveryIsCurrent = useCallback(() => mounted.current && appActive.current &&
    scopeRef.current.desktopStatus === '在线' && scopeRef.current.desktopId === desktopId &&
    scopeRef.current.request === request && scopeRef.current.connectionGeneration === connectionGeneration,
  [connectionGeneration, desktopId, request]);
  const recoverActiveTurn = useCallback(async () => {
    const active = activeTurnRef.current;
    if (!appActive.current || !active || active.terminal || desktopStatus !== '在线' || recoveryInFlight.current || awaitingSendReceipts.current.has(active.requestId)) return;
    const token = Symbol();
    recoveryInFlight.current = token;
    const isCurrent = () => recoveryInFlight.current === token && recoveryIsCurrent() &&
      activeTurnRef.current?.requestId === active.requestId && !activeTurnRef.current.terminal;
    try {
      const operation = await business.operation(active.requestId);
      if (!isCurrent()) return;
      const state = operation ? operation.progress as ConversationRequestState : await api.getRequest(active.requestId);
      if (isCurrent()) applyRequestState(state);
    } catch (cause) {
      if (!isCurrent()) return;
      if (errorCode(cause) === 'remote_request_not_found') {
        // Explicit absence is authoritative after gateway restart/record expiry.
        // Do not retry the send or pretend it completed successfully.
        commitTurn(current => current?.requestId === active.requestId ? {
          ...current, terminal: true, event: 'assistant.failed', errorCode: 'remote_request_not_found',
        } : current);
        setError('Desktop 已无此远程请求，已结束旧生成状态并重新读取会话；不会自动重发。');
        await Promise.all([
          scopeRef.current.selectedConversationId === active.conversationId ? loadMessages(active.conversationId) : Promise.resolve(),
          refreshOpenedSessions(),
        ]);
      } else {
        const message = historyError(cause);
        if (message) setError(`无法恢复生成状态：${message}`);
      }
    } finally {
      if (recoveryInFlight.current === token) recoveryInFlight.current = null;
    }
  }, [api, business, applyRequestState, commitTurn, desktopStatus, loadMessages, recoveryIsCurrent, refreshOpenedSessions]);

  useEffect(() => {
    if (desktopStatus !== '在线' || !selectedConversationId) return;
    let cancelled = false;
    api
      .listSendQueue(selectedConversationId)
      .then(async snapshot => {
        if (cancelled || !Array.isArray(snapshot.items)) return;
        commitQueue(current => [
          ...current.filter(
            item => item.conversationId !== selectedConversationId,
          ),
          ...snapshot.items.map(item => ({
            ...item,
            conversationId: selectedConversationId,
            text: item.text || '',
          })),
        ]);
        if (
          snapshot.activeRequestId &&
          (!activeTurnRef.current || activeTurnRef.current.terminal)
        ) {
          const state = await api.getRequest(snapshot.activeRequestId);
          if (cancelled) return;
          commitTurn({
            requestId: state.requestId,
            conversationId: selectedConversationId,
            submittedText: '',
            text: state.text,
            reasoning: state.reasoning,
            toolCalls: state.toolCalls,
            segmentId: state.segmentId || undefined,
            event: state.event,
            eventSequence: state.eventSequence,
            terminal: state.terminal,
            truncated: state.truncated,
          });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api, desktopStatus, selectedConversationId, commitQueue, commitTurn]);

  const recoverQueue = useCallback(async () => {
    if (!recoveryIsCurrent() || queueInFlight.current || !queuedSendsRef.current.length) return;
    const token = Symbol();
    queueInFlight.current = token;
    const isCurrent = () => queueInFlight.current === token && recoveryIsCurrent();
    try {
      for (const queued of [...queuedSendsRef.current]) {
        try {
          const state = await api.getRequest(queued.requestId);
          if (!isCurrent()) return;
          if (!queuedSendsRef.current.some(item => item.requestId === queued.requestId)) continue;
          if (state.terminal) {
            if (awaitingSendReceipts.current.has(queued.requestId)) settledSendReceipts.current.add(queued.requestId);
            commitQueue(current =>
              current.filter(item => item.requestId !== queued.requestId),
            );
            if (scopeRef.current.selectedConversationId === queued.conversationId)
              loadMessages(queued.conversationId);
          } else if (
            state.event !== 'conversation.queue.pending' &&
            state.event !== 'conversation.command.pending' &&
            state.event !== 'conversation.command.accepted'
          ) {
            commitQueue(current =>
              current.filter(item => item.requestId !== queued.requestId),
            );
            commitTurn({
              requestId: queued.requestId,
              conversationId: queued.conversationId,
              submittedText: queued.text,
              text: state.text,
              reasoning: state.reasoning,
              toolCalls: state.toolCalls,
              segmentId: state.segmentId || undefined,
              event: state.event,
              eventSequence: state.eventSequence,
              terminal: false,
              truncated: state.truncated,
            });
          }
        } catch (cause) {
          if (!isCurrent()) return;
          if (historyError(cause)) setError('待发请求状态暂不可用，请稍后核对。');
        }
      }
    } finally {
      if (queueInFlight.current === token) queueInFlight.current = null;
    }
  }, [api, commitQueue, commitTurn, loadMessages, recoveryIsCurrent]);

  const handleStreamEvent = useCallback(
    (event: ConversationStreamEvent) => {
      const payload = event.payload;
      const requestId =
        typeof payload.requestId === 'string' ? payload.requestId : '';
      const conversationId =
        typeof payload.conversationId === 'string'
          ? payload.conversationId
          : '';
      const sequence = Number(payload.eventSequence) || 0;
      if (event.event === 'conversation.tasks.updated' && conversationId === scopeRef.current.selectedConversationId && Array.isArray(payload.tasks)) {
        setTasks(payload.tasks as ConversationTask[]);
      }
      if (conversationId && conversationId === scopeRef.current.selectedConversationId &&
        typeof payload.toolCallId === 'string' && ['conversation.choice.resolved', 'conversation.choice.required'].includes(event.event)) {
        const toolCallId = payload.toolCallId;
        const choiceKey = JSON.stringify([conversationId, requestId, toolCallId]);
        if (event.event === 'conversation.choice.resolved') {
          resolvedChoiceEvents.current.set(choiceKey, sequence || Infinity);
          if (resolvedChoiceEvents.current.size > 200) {
            const oldest = resolvedChoiceEvents.current.keys().next().value;
            if (oldest) resolvedChoiceEvents.current.delete(oldest);
          }
          setPendingChoices(current => {
            const pending = current[toolCallId];
            if (!pending || pending.conversationId !== conversationId || (pending.requestId && requestId && pending.requestId !== requestId)) return current;
            const next = {...current};
            delete next[toolCallId];
            return next;
          });
        } else if (Array.isArray(payload.questions)) {
          const turn = activeTurnRef.current;
          const localActive = turn?.conversationId === conversationId && turn.requestId;
          const resolvedAt = resolvedChoiceEvents.current.get(choiceKey);
          if ((!localActive || (turn?.terminal ? requestId !== localActive : requestId === localActive)) &&
            (resolvedAt === undefined || sequence > resolvedAt)) {
            setPendingChoices(current => ({
              ...current,
              [toolCallId]: {
                conversationId, requestId: requestId || undefined,
                questions: payload.questions as Array<{question: string; header: string; options: Array<{label: string; description: string}>}>,
              },
            }));
          }
        }
      }
      if (isTerminalEvent(event.event) && requestId && conversationId === scopeRef.current.selectedConversationId) {
        setPendingChoices(current => {
          const kept = Object.entries(current).filter(([, pending]) => pending.conversationId !== conversationId || pending.requestId !== requestId);
          return kept.length === Object.keys(current).length ? current : Object.fromEntries(kept);
        });
      }

      const queued = queuedSendsRef.current.find(
        item => item.requestId === requestId,
      );
      if (
        queued &&
        (event.event === 'assistant.started' ||
          event.event === 'assistant.delta')
      ) {
        commitQueue(current =>
          current.filter(item => item.requestId !== requestId),
        );
        commitTurn(current =>
          current?.requestId === requestId
            ? current
            : {
                requestId,
                conversationId: conversationId || queued.conversationId,
                submittedText: queued.text,
                text: '',
                reasoning: '',
                event: 'conversation.command.pending',
                eventSequence: 0,
                terminal: false,
                truncated: false,
              },
        );
      }
      if (isTerminalEvent(event.event) && awaitingSendReceipts.current.has(requestId)) settledSendReceipts.current.add(requestId);
      if (queued && isTerminalEvent(event.event)) {
        commitQueue(current =>
          current.filter(item => item.requestId !== requestId),
        );
      }
      if (isTerminalEvent(event.event) && conversationId === scopeRef.current.selectedConversationId) streamTerminalPending.current = true;
      let becameTerminal = false;
      let acceptedUpdate = false;
      commitTurn(current => {
        if (!current || current.requestId !== requestId || current.terminal)
          return current;
        if (sequence < 1 || sequence <= current.eventSequence) return current;
        acceptedUpdate = true;
        const terminal = isTerminalEvent(event.event);
        const nextSegmentId = event.event === 'assistant.delta'
          ? stringValue(payload.segmentId) || current.segmentId
          : current.segmentId;
        const segmentChanged = Boolean(nextSegmentId && nextSegmentId !== current.segmentId);
        const streamingUiMessageId = event.event === 'assistant.delta'
          ? stringValue(payload.uiMessageId) || (segmentChanged ? undefined : current.streamingUiMessageId)
          : current.streamingUiMessageId;
        becameTerminal = terminal;
        return {
          ...current,
          conversationId: conversationId || current.conversationId,
          // Stream state is request progress only; never used as list data.
          text: event.event === 'assistant.delta'
            ? (segmentChanged ? '' : current.text) + stringValue(payload.textDelta)
            : current.text,
          reasoning: event.event === 'assistant.delta'
            ? (segmentChanged ? '' : current.reasoning) + stringValue(payload.reasoningDelta)
            : current.reasoning,
          segmentId: nextSegmentId,
          streamingUiMessageId,
          previousStreamingUiMessageId: current.streamingUiMessageId && current.streamingUiMessageId !== streamingUiMessageId
            ? current.streamingUiMessageId : current.previousStreamingUiMessageId,
          historyLoaded: terminal ? current.historyLoaded : false,
          submittedUiMessageId: event.event === 'assistant.started' ? stringValue(payload.userUiMessageId) || current.submittedUiMessageId : current.submittedUiMessageId,
          toolCalls: event.event === 'assistant.delta' && Array.isArray(payload.toolCalls)
            ? mergeLiveToolCalls(segmentChanged ? undefined : current.toolCalls, payload.toolCalls as RemoteMessage['payload']['toolCalls'])
            : segmentChanged ? [] : current.toolCalls,
          event: event.event,
          eventSequence: Math.max(current.eventSequence, sequence),
          terminal,
          truncated: current.truncated,
          errorCode:
            event.event === 'assistant.failed' ||
            event.event === 'conversation.operation.failed'
              ? stringValue(payload.code) || 'remote_operation_failed'
              : current.errorCode,
        };
      }, event.event !== 'assistant.delta');
      if (event.event === 'assistant.delta' && conversationId === scopeRef.current.selectedConversationId && (acceptedUpdate || activeTurnRef.current?.requestId !== requestId)) {
        lastStreamAt.current = Date.now(); streamTerminalPending.current = false;
        const uiId = stringValue(payload.uiMessageId);
        const existing = uiId ? streamedRows.current.get(uiId) : null;
        if (uiId && (!existing || sequence > existing.sequence)) {
          const stored = messagesRef.current.find(message => message.uiMessageId === uiId);
          const baseText = typeof stored?.payload.content === 'string' ? stored.payload.content : Array.isArray(stored?.payload.content) && stored.payload.content.every(part => part?.type === 'text') ? stored.payload.content.map(part => part.text || '').join('') : '';
          const mergeAt = (current: string, delta: string, offset: unknown, baseline: string): string | null => {
            if (!delta) return current || baseline;
            if (!Number.isSafeInteger(offset) || Number(offset) < 0) return current + delta;
            const start = Number(offset);
            const prefix = current.length >= start ? current : baseline.length >= start ? baseline : null;
            if (prefix === null) return null;
            const overlap = Math.min(prefix.length - start, delta.length);
            if (overlap > 0 && prefix.slice(start, start + overlap) !== delta.slice(0, overlap)) return null;
            return prefix.slice(0, start) + delta + prefix.slice(start + delta.length);
          };
          const nextText = mergeAt(existing?.text || '', stringValue(payload.textDelta), payload.textOffset, baseText);
          const nextReasoning = mergeAt(existing?.reasoning || '', stringValue(payload.reasoningDelta), payload.reasoningOffset, stored?.payload.reasoningContent || '');
          if (nextText === null || nextReasoning === null) {
            lastStreamAt.current = 0;
            if (Date.now() - (missingStreamRows.current.get(uiId) || 0) >= 800) {missingStreamRows.current.set(uiId, Date.now()); messageRefresh.request(conversationId, false).catch(() => undefined);}
            return;
          }
          const row = {sequence, text: nextText, reasoning: nextReasoning, status: stringValue(payload.status),
            startTime: typeof payload.startTime === 'number' && Number.isFinite(payload.startTime) && payload.startTime > 0
              ? payload.startTime : existing?.startTime,
            toolCalls: Array.isArray(payload.toolCalls) ? mergeLiveToolCalls(existing?.toolCalls, payload.toolCalls as RemoteMessage['payload']['toolCalls']) : existing?.toolCalls};
          streamedRows.current.set(uiId, row); streamRevision.current++;
          if (messagesRef.current.some(message => message.uiMessageId === uiId)) {
            const next = applyStreamRows(messagesRef.current); messagesRef.current = next; setMessages(next);
          } else if (Date.now() - (missingStreamRows.current.get(uiId) || 0) >= 800) {
            missingStreamRows.current.set(uiId, Date.now()); messageRefresh.request(conversationId, false).catch(() => undefined);
          }
        } else if (!uiId) messageRefresh.request(conversationId, false).catch(() => undefined);
      }

      if (
        (becameTerminal || event.event === 'assistant.started' ||
          (isTerminalEvent(event.event) && activeTurnRef.current?.requestId !== requestId)) &&
        conversationId
      ) {
        if (scopeRef.current.selectedConversationId === conversationId) {
          // Desktop emits assistant.started only after the user message has
          // been persisted by its Renderer lease holder.
          loadMessages(conversationId).catch(() => undefined);
        }
        if (becameTerminal) {
          refreshCatalog().catch(() => undefined);
          refreshOpenedSessions().catch(() => undefined);
        }
      }
    },
    [applyStreamRows, commitQueue, commitTurn, loadMessages, messageRefresh, refreshCatalog, refreshOpenedSessions],
  );

  useEffect(() => {
    return subscribeEvents((eventDesktopId, event) => {
      if (eventDesktopId !== desktopId) return;

      if (event.event === 'remote.operation.recovered' || event.event === 'remote.operation.recovery.failed') {
        const state = event.payload.state;
        setError(event.event === 'remote.operation.recovery.failed' ? '部分原操作结果暂未确认，请勿重复提交。' : state === 'interrupted' || state === 'unknown' ? 'Desktop 重启或原操作记录不可用，结果未知。已刷新历史，请检查后再决定；不会自动重发。' : state === 'failed' ? '原操作未完成，请刷新检查。' : '');
        refreshCatalog().catch(() => undefined);
        refreshOpenedSessions().catch(() => undefined);
        if (scopeRef.current.selectedConversationId) loadMessages(scopeRef.current.selectedConversationId).catch(() => undefined);
      }
      if (event.event === 'conversation.windows.changed') {
        refreshCatalog().catch(() => undefined);
        refreshOpenedSessions().catch(() => undefined);
        const selected = scopeRef.current.selectedConversationId;
        if (selected) {
          verifiedRuntime.current = null;
          loadMessages(selected).catch(() => undefined);
        }
        recoverActiveTurn().catch(() => undefined);
      }
      handleStreamEvent(event as ConversationStreamEvent);
    });
  }, [desktopId, handleStreamEvent, loadMessages, recoverActiveTurn, refreshCatalog, refreshOpenedSessions, subscribeEvents]);

  useEffect(() => {
    return () => {
      // A Mobile view never owns SQLite. Tell Desktop to close only its idle,
      // hidden Renderer writer when this workspace is unmounted or changes Desktop.
      releaseConversation(scopeRef.current.selectedConversationId);
    };
  }, [releaseConversation]);


  useEffect(() => {
    setCatalog(peekSettings<ConversationListResult>(request, desktopId, 'conversation.list', {limit: 100})?.conversations || []);

    streamedRows.current.clear(); missingStreamRows.current.clear(); streamRevision.current++; lastStreamAt.current = 0;
    selectedOpenedTitleRef.current = '';
    deferredOpen.current = '';
    missingConversationIds.current.clear();
    navigationVersion.current += 1; preserveEmptySelection.current = false;


    deletedUiMessageIdsRef.current.clear();
    liveHistory.current = false;
    setPreview(undefined);
    setMessages([]);
    openedSessionsRef.current = [];
    setOpenedSessions([]);
    setDraftOpening('');
    setOpenedSessionsDesktop('');
    setControlledConversationIds([]);
    setSelectedConversationId('');
    commitTurn(null);
    commitQueue([]);
    commitLocal(() => []);
  }, [commitLocal, commitQueue, commitTurn, desktopId, request, setDraftOpening]);

  useEffect(() => {
    if (desktopStatus === '在线') {
      refreshCatalog().catch(() => undefined);
      refreshOpenedSessions().catch(() => undefined);
    }
  }, [desktopStatus, refreshCatalog, refreshOpenedSessions]);

  useEffect(() => {
    if (!selectedConversationId || liveHistory.current) return;
    let current = true;
    readConversationPreview(request, desktopId, selectedConversationId).then(cached => {
      if (current && cached && !liveHistory.current && scopeRef.current.selectedConversationId === selectedConversationId) setPreview(cached);
    });
    return () => {current = false;};
  }, [desktopId, request, selectedConversationId]);

  useEffect(() => {
    if (selectedConversationId && desktopStatus === '在线') {
      loadMessages(selectedConversationId).catch(() => undefined);
    } else {
      messageEpoch.current += 1;
      setMessagesLoading(false);
      if (!selectedConversationId) setMessages([]);
    }
  }, [desktopStatus, loadMessages, selectedConversationId]);

  useEffect(() => {
    if (desktopStatus !== '在线') return;
    // The connection may come online while backgrounded. Gate the work, not
    // timer registration: changing appActive.current never reruns this effect.
    const poll = () => {
      if (!appActive.current) return;
      recoverActiveTurn().catch(() => undefined);
      recoverQueue().catch(() => undefined);
    };
    poll();
    const timer = setInterval(poll, 2500);
    return () => {
      clearInterval(timer);
      recoveryInFlight.current = null;
      queueInFlight.current = null;
    };
  }, [desktopStatus, recoverActiveTurn, recoverQueue]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      const wasActive = appActive.current;
      appActive.current = state === 'active';
      if (!appActive.current) {
        recoveryInFlight.current = null;
        queueInFlight.current = null;
        return;
      }
      if (!wasActive && scopeRef.current.desktopStatus === '在线') {
        const id = scopeRef.current.selectedConversationId;

        refreshCatalog().catch(() => undefined);
        refreshOpenedSessions().catch(() => undefined);
        if (id) {
          business.invalidate(id);
          verifiedRuntime.current = null;
          setAuthoritativeRuntime(null);
          loadMessages(id).catch(() => undefined);
        }
        recoverActiveTurn().catch(() => undefined);
        recoverQueue().catch(() => undefined);
      }
    });
    return () => subscription.remove();
  }, [business, loadMessages, recoverActiveTurn, recoverQueue, refreshCatalog, refreshOpenedSessions]);


  const assertControl = useCallback((conversationId: string) => {
    if (desktopStatus !== '在线') throw new Error('连接正在恢复，暂时无法操作；已保留当前会话。');
    if (conversationId !== draftOpeningRef.current && canControlConversation(conversationId)) return;
    throw new Error('该会话正在由 Desktop 控制，请先点击“接管会话”。');
  }, [canControlConversation, desktopStatus]);


  const dispatchMessage = useCallback(
    async (
      text: string,
      uploadIds: string[] = [],
      reaskUiMessageId?: string,
      legacyControlVerified = false,
    ) => {
      const body = text;
      if (
        !selectedConversationId ||
        (!reaskUiMessageId && !body.trim() && uploadIds.length === 0)
      )
        return;
      if (!legacyControlVerified) assertControl(selectedConversationId);
      const shouldQueue = Boolean(
        !reaskUiMessageId && ((activeTurnRef.current && !activeTurnRef.current.terminal) || (authoritativeRuntime?.conversationId === selectedConversationId && authoritativeRuntime.execution.state !== 'idle')),
      );
      const turn = activeTurnRef.current;
      const verified = verifiedRuntime.current;
      const interruptRequestId = shouldQueue && turn && turn.conversationId === selectedConversationId &&
        !turn.terminal && verified?.runtime === authoritativeRuntime && verified?.connectionGeneration === connectionGeneration &&
        authoritativeRuntime?.conversationId === selectedConversationId &&
        'supportsSendInterrupt' in authoritativeRuntime && authoritativeRuntime.supportsSendInterrupt === true
        ? turn.requestId : undefined;
      // Invalidate history reads started for the previous turn before replacing it.
      messageEpoch.current += 1;
      setMessagesLoading(false);
      const tracked = reaskUiMessageId
        ? requestTracked(
            desktopId,
            'conversation.message.reask',
            {
              conversationId: selectedConversationId,
              uiMessageId: reaskUiMessageId,
            },
            30_000,
          )
        : api.send(selectedConversationId, body, uploadIds, interruptRequestId);

      awaitingSendReceipts.current.add(tracked.requestId);
      if (shouldQueue)
        commitQueue(current => [
          ...current,
          {
            requestId: tracked.requestId,
            conversationId: selectedConversationId,
            text: body,
            position: current.length + 1,
          },
        ]);
      if (!shouldQueue) {
        commitTurn({
          requestId: tracked.requestId,
          conversationId: selectedConversationId,
          submittedText: body,
          text: '',
          reasoning: '',
          event: 'conversation.command.pending',
          eventSequence: 0,
          terminal: false,
          truncated: false,
        });
      }
      setError('');
      try {
        const accepted = (await tracked.response) as {
          queued?: boolean;
          position?: number;
          accepted?: boolean;
        };
        // A buffered input may be persisted at a tool boundary before its RPC ACK.
        // Its terminal receipt belongs to the input, not to the still-running parent.
        if (settledSendReceipts.current.has(tracked.requestId)) return;
        // Durable admission says nothing about which turn is executing. Keep a
        // queued input in place until its authoritative queue/started event.
        if (accepted.accepted && shouldQueue) return;
        if (accepted.queued) {
          if (!shouldQueue)
            commitQueue(current => [
              ...current,
              {
                requestId: tracked.requestId,
                conversationId: selectedConversationId,
                text: body,
                position: Number(accepted.position) || 1,
              },
            ]);
          else
            commitQueue(current =>
              current.map(item =>
                item.requestId === tracked.requestId
                  ? {
                      ...item,
                      position: Number(accepted.position) || item.position,
                    }
                  : item,
              ),
            );
        } else if (
          shouldQueue &&
          queuedSendsRef.current.some(
            item => item.requestId === tracked.requestId,
          )
        ) {
          commitQueue(current =>
            current.filter(item => item.requestId !== tracked.requestId),
          );
          commitTurn({
            requestId: tracked.requestId,
            conversationId: selectedConversationId,
            submittedText: body,
            text: '',
            reasoning: '',
            event: 'conversation.command.pending',
            eventSequence: 0,
            terminal: false,
            truncated: false,
          });
        }
      } catch (cause) {
        if (settledSendReceipts.current.has(tracked.requestId)) return;
        const code = errorCode(cause);
        const uncertain = recoveringSendCodes.has(code);
        commitTurn(current =>
          current?.requestId === tracked.requestId && !current.terminal
            ? {
                ...current,
                terminal: !uncertain,
                event: uncertain
                  ? 'conversation.command.recovering'
                  : 'assistant.failed',
                errorCode: code,
              }
            : current,
        );
        if (!uncertain) setError(errorMessage(cause));
        if (!uncertain) {
          commitQueue(current =>
            current.filter(item => item.requestId !== tracked.requestId),
          );
          commitTurn(current =>
            current?.requestId === tracked.requestId
              ? {
                  ...current,
                  historyLoaded: true,
                }
              : current,
          );
          throw cause;
        }
        return tracked.requestId;
      } finally {
        awaitingSendReceipts.current.delete(tracked.requestId);
        settledSendReceipts.current.delete(tracked.requestId);
      }
    },
    [
      api,
      assertControl,
      authoritativeRuntime,
      connectionGeneration,
      commitQueue,
      commitTurn,
      desktopId,
      requestTracked,
      selectedConversationId,
    ],
  );

  const sendMessage = useCallback(async (text: string, uploads?: string[], reaskId?: string) => {
    await dispatchMessage(text, uploads, reaskId);
  }, [dispatchMessage]);

  const stageLocalSend = useCallback((text: string) => {
    const id = scopeRef.current.selectedConversationId;
    if (!id || !text.trim()) return false;
    if (text.length > 100_000) throw new Error('该消息过长，连接恢复后可直接发送。');
    if (localSendsRef.current.length >= 30) throw new Error('本机待发消息已满，请先移除或等待发送。');
    const entry: LocalSend = {id: ++nextLocalId.current, conversationId: id, text, state: 'waiting'};
    commitLocal(current => [...current, entry]);
    return true;
  }, [commitLocal]);

  const removeLocalSend = useCallback((id: number) => {
    commitLocal(current => current.filter(item => item.id !== id || item.state === 'sending' || item.state === 'checking'));
  }, [commitLocal]);

  const checkingId = localSends.find(item => item.state === 'checking' && item.conversationId === selectedConversationId)?.requestId;
  useEffect(() => {
    if (!checkingId || desktopStatus !== '在线') return;
    let active = true;
    let running = false;
    const check = async () => {
      if (!active || running || !appActive.current) return;
      running = true;
      try {
        const state = await api.getRequest(checkingId);
        if (!active || scopeRef.current.connectionGeneration !== connectionGeneration ||
          scopeRef.current.desktopStatus !== '在线' || scopeRef.current.selectedConversationId !== selectedConversationId ||
          state.requestId !== checkingId || state.conversationId !== selectedConversationId) return;
        if (state.terminal && (state.event === 'assistant.failed' || state.event === 'conversation.operation.failed')) {
          commitLocal(items => items.map(item => item.requestId === checkingId ? {...item, state: 'failed'} : item));
        } else {
          commitLocal(items => items.filter(item => item.requestId !== checkingId));
        }
      } catch (cause) {
        if (active && errorCode(cause) === 'remote_request_not_found') {
          commitLocal(items => items.map(item => item.requestId === checkingId ? {...item, state: 'unknown'} : item));
        }
      } finally {running = false;}
    };
    check();
    const timer = setInterval(check, 2500);
    return () => {active = false; clearInterval(timer);};
  }, [api, checkingId, commitLocal, connectionGeneration, desktopStatus, selectedConversationId]);

  useEffect(() => {
    if (drainingLocalSend.current || desktopStatus !== '在线' || !appActive.current || draftOpeningId === selectedConversationId) return;
    const head = localSendsRef.current.find(item => item.conversationId === selectedConversationId && item.state !== 'failed' && item.state !== 'unknown');
    if (!head || head.state !== 'waiting') return;
    if (activeTurn?.conversationId === selectedConversationId && !activeTurn.terminal && activeTurn.event === 'conversation.command.recovering') return;
    const runtime = authoritativeRuntime?.conversationId === selectedConversationId ? authoritativeRuntime : null;
    const negotiated = business.usesView();
    if (negotiated && (!runtime?.control.canWrite || runtime.execution.state === 'recovering' ||
      verifiedRuntime.current?.runtime !== runtime || verifiedRuntime.current?.connectionGeneration !== connectionGeneration)) return;
    if (!negotiated && !controlledConversationIds.includes(selectedConversationId)) return;
    const current = () => mounted.current && appActive.current && scopeRef.current.request === request && scopeRef.current.desktopId === desktopId &&
      scopeRef.current.desktopStatus === '在线' && scopeRef.current.connectionGeneration === connectionGeneration &&
      scopeRef.current.selectedConversationId === head.conversationId;
    drainingLocalSend.current = true;
    let dispatched = false;
    const setState = (state: LocalSend['state']) => commitLocal(items => items.map(item => item.id === head.id ? {...item, state} : item));
    (async () => {
      if (!negotiated) {
        // Legacy advisory window state alone is never permission to drain a message.
        const opened = await api.listOpenedSessions();
        if (!current() || business.usesView()) return;
        if (!opened.sessions?.some(item => item.conversationId === head.conversationId && item.controlledByThisDevice)) {
          drainingLocalSend.current = false;
          setControlledConversationIds(ids => ids.filter(id => id !== head.conversationId));
          return;
        }
      }
      if (!current() || !localSendsRef.current.some(item => item.id === head.id && item.state === 'waiting')) return;
      setState('sending');
      dispatched = true;
      // Once handed to requestTracked, this entry never goes back to local
      // waiting; the existing original-request recovery handles uncertain ACKs.
      const unconfirmedId = await dispatchMessage(head.text, [], undefined, !negotiated);
      drainingLocalSend.current = false;
      if (mounted.current) commitLocal(items => unconfirmedId
        ? items.map(item => item.id === head.id ? {...item, requestId: unconfirmedId, state: 'checking'} : item)
        : items.filter(item => item.id !== head.id));
    })().catch(cause => {
      drainingLocalSend.current = false;
      if (!mounted.current) return;
      if (dispatched || current() && !recoveringSendCodes.has(errorCode(cause))) setState('failed');
      if (current() && !recoveringSendCodes.has(errorCode(cause))) setError(errorMessage(cause));
    }).finally(() => {if (!dispatched) drainingLocalSend.current = false;});
  }, [activeTurn, api, authoritativeRuntime, business, commitLocal, connectionGeneration, controlledConversationIds, draftOpeningId,
    desktopId, desktopStatus, dispatchMessage, localSends, request, selectedConversationId]);

  const retryLastVisibleMessage = useCallback(
    async (uiMessageId: string, role: 'user' | 'assistant') => {
      if (activeTurnRef.current && !activeTurnRef.current.terminal) {
        throw new Error('当前回复仍在生成或执行工具，请先停止或等待本轮结束。');
      }
      const last = [...messages]
        .reverse()
        .find(item => item.role === 'user' || item.role === 'assistant');
      if (!last || last.role !== role || last.uiMessageId !== uiMessageId) {
        throw new Error(role === 'user' ? '仅允许重发送最后一条用户消息。' : '仅允许重答最后一条 Assistant 回复。');
      }
      // Desktop reuses the existing persisted user turn (and any persisted
      // attachments), so Mobile must not create a duplicate message or upload.
      await sendMessage('', [], uiMessageId);
    },
    [messages, sendMessage],
  );
  const reaskLastAssistant = useCallback(
    (uiMessageId: string) => retryLastVisibleMessage(uiMessageId, 'assistant'),
    [retryLastVisibleMessage],
  );
  const resendLastUser = useCallback(
    (uiMessageId: string) => retryLastVisibleMessage(uiMessageId, 'user'),
    [retryLastVisibleMessage],
  );

  const removeQueuedSend = useCallback(
    async (requestId: string) => {
      const queued = queuedSendsRef.current.find(
        item => item.requestId === requestId,
      );
      if (!queued) return;
      assertControl(queued.conversationId);
      await api.removeQueuedSend(queued.conversationId, requestId);
      commitQueue(current =>
        current.filter(item => item.requestId !== requestId),
      );
    },
    [api, assertControl, commitQueue],
  );

  const submitChoice = useCallback(async (toolCallId: string, responses: Array<Record<string, unknown>>) => {
    const pending = pendingChoices[toolCallId];
    if (!pending || pending.conversationId !== selectedConversationId) throw new Error('该选择已失效，请刷新会话。');
    assertControl(pending.conversationId);
    await request(desktopId, 'conversation.choice.submit', {
      conversationId: pending.conversationId,
      toolCallId,
      responses,
    }, 60_000);
    const resolvedKey = JSON.stringify([pending.conversationId, pending.requestId || '', toolCallId]);
    resolvedChoiceEvents.current.set(resolvedKey, Infinity);
    if (resolvedChoiceEvents.current.size > 200) {
      const oldest = resolvedChoiceEvents.current.keys().next().value;
      if (oldest) resolvedChoiceEvents.current.delete(oldest);
    }
    setPendingChoices(current => {
      const active = current[toolCallId];
      if (!active || active.conversationId !== pending.conversationId ||
        (active.requestId && pending.requestId && active.requestId !== pending.requestId)) return current;
      const next = {...current};
      delete next[toolCallId];
      return next;
    });
  }, [assertControl, desktopId, pendingChoices, request, selectedConversationId]);


  const releaseSelectedConversation = useCallback(() => {
    navigationVersion.current += 1;

    releaseConversation(scopeRef.current.selectedConversationId);
  }, [releaseConversation]);


  const cancelActiveTurn = useCallback(async () => {
    const active = activeTurnRef.current;
    if (!active || active.terminal) return;
    assertControl(active.conversationId);
    try { await api.cancel(active.conversationId); }
    catch (cause) {
      if (errorCode(cause) !== 'remote_conversation_not_generating') throw cause;
      // The cancel target may already have finished or disappeared. Reconcile
      // its original request instead of leaving a permanently spinning stop UI.
      await recoverActiveTurn();
    }
  }, [api, assertControl, recoverActiveTurn]);

  const closeConversation = useCallback(async (conversationId: string) => {

    snapshots.remove(conversationId);
    if (!conversationId) return;
    assertControl(conversationId);
    if (closingConversations.current.has(conversationId)) return {closing: true};
    const controller = new AbortController();
    closingConversations.current.set(conversationId, controller);
    const operation = trackCommand({desktopId, tracked: requestTracked(desktopId, 'conversation.close', {conversationId}, 45_000), request, signal: controller.signal, keepTracking: true});
    setOperationNotice('正在关闭会话…');
    try {
      await operation.admitted;
      await operation.completion;
      if (controller.signal.aborted || scopeRef.current.desktopId !== desktopId) return {closing: true};
    } catch (cause) {
      if (controller.signal.aborted || scopeRef.current.desktopId !== desktopId) return {closing: true};
      setError(errorMessage(cause));
      throw cause;
    } finally {
      if (closingConversations.current.get(conversationId) === controller) closingConversations.current.delete(conversationId);
      if (!controller.signal.aborted && scopeRef.current.desktopId === desktopId) setOperationNotice('');
    }
    if (scopeRef.current.selectedConversationId === conversationId) {
      navigationVersion.current += 1; preserveEmptySelection.current = true;
    }

    if (scopeRef.current.selectedConversationId === conversationId) {
      messageEpoch.current += 1;
      scopeRef.current.selectedConversationId = '';
      selectedOpenedTitleRef.current = '';
      deletedUiMessageIdsRef.current.clear();
      setSelectedConversationId('');
      setMessages([]);
      setTasks([]);
      setConversationModel('');
      setConversationAssistant({code: '', name: '', avatarUrl: ''});
      setPendingChoices({});
      setMessagePage({pageSize: 50, nextBeforeUiOrder: null, hasMore: false});
      commitTurn(current =>
        current?.conversationId === conversationId ? null : current,
      );
    }
    await Promise.all([refreshOpenedSessions(), refreshCatalog()]);
    return {closing: false};
  }, [assertControl, commitTurn, desktopId, request, requestTracked, refreshCatalog, refreshOpenedSessions, snapshots]);



  const removeConversationFromView = useCallback((conversationId: string) => {
    if (scopeRef.current.selectedConversationId === conversationId) messageRefresh.cancel();
    forgetMissingConversation(conversationId);
  }, [forgetMissingConversation, messageRefresh]);


  const removeMessageFromView = useCallback((uiMessageId: string) => {
    if (!uiMessageId) return;
    deletedUiMessageIdsRef.current.add(uiMessageId);

    snapshots.remove(scopeRef.current.selectedConversationId);
    removeConversationPreview(request, desktopId, scopeRef.current.selectedConversationId);
    setPreview(undefined);
    // Invalidate any pre-deletion history response. Hide only the exact UI ID,
    // never infer aliases from text or a shared canonical messageId.
    messageEpoch.current += 1;
    setMessagesLoading(false);
    const remaining = messagesRef.current.filter(message => !deletedUiMessageIdsRef.current.has(message.uiMessageId));
    messagesRef.current = remaining;
    setMessages(remaining);
    commitTurn(current => current?.terminal ? {...current, historyLoaded: true} : current);
  }, [commitTurn, desktopId, request, snapshots]);


  const refreshMessages = useCallback(async () => {
    if (selectedConversationId) await loadMessages(selectedConversationId);
  }, [loadMessages, selectedConversationId]);

  const showSelectedOnDesktop = useCallback(async () => {
    if (selectedConversationId) {
      await api.showOnDesktop(selectedConversationId);
    }
  }, [api, selectedConversationId]);

  return {
    listAssistants: api.listAssistants,
    createConversation,
    queuedSends,
    localSends,
    stageLocalSend,
    removeLocalSend,
    removeQueuedSend,
    creatingConversation,
    operationNotice,

    configured,
    catalog,
    catalogPage,
    catalogLoading,
    selectedConversationId,
    selectedConversation:
      catalog.find(item => item.conversationId === selectedConversationId) ??
      (selectedConversationId && selectedOpenedTitleRef.current
        ? {
            conversationId: selectedConversationId,
            title: selectedOpenedTitleRef.current,
            format: 'sqlite' as const,
            revision: 0,
            createdAt: '',
            updatedAt: '',
            byteSize: 0,
            project: null,
            migrationRequired: false,
            readable: true,
            window: null,
          }
        : null),
    messages: preview?.conversation.conversationId === selectedConversationId ? preview.messages : messages,
    showingPreview: preview?.conversation.conversationId === selectedConversationId,
    previewTitle: preview?.conversation.conversationId === selectedConversationId ? preview?.conversation.title : '',
    messagePage,
    messagesLoading,
    activeTurn,
    tasks,
    conversationModel,
    conversationAssistant,
    openedSessions,

    openedSessionsReady: openedSessionsDesktop === desktopId,
    authoritativeRuntime: authoritativeRuntime?.conversationId === selectedConversationId ? authoritativeRuntime : null,
    openingDraft: Boolean(selectedConversationId && draftOpeningId === selectedConversationId),
    conversationControlOwner: selectedConversationId && draftOpeningId === selectedConversationId ? 'unknown'
      : authoritativeRuntime?.conversationId === selectedConversationId && authoritativeRuntime.control.owner !== 'unknown'
        ? authoritativeRuntime.control.owner
        : displayOwners.get(selectedConversationId) ?? openedOwner(openedSessions.find(item => item.conversationId === selectedConversationId)),
    canControlConversation,
    takeoverConversation,
    handoffConversation,
    closeConversation,
    refreshOpenedSessions,
    pendingChoices,
    submitChoice,
    error,
    refreshCatalog,
    refreshMessages,
    loadMoreCatalog,
    selectConversation,
    loadOlderMessages,
    sendMessage,
    reaskLastAssistant,
    resendLastUser,
    cancelActiveTurn,
    showSelectedOnDesktop,
    releaseSelectedConversation,
    removeMessageFromView,

    removeConversationFromView,
  };
}



function openedOwner(item?: OpenedConversationSession): Runtime['control']['owner'] {
  return !item ? 'unknown' : item.controlledByThisDevice ? 'this_device' : item.mobileControlled ? 'other_device' : 'desktop';
}

function isTerminalEvent(event: string): boolean {
  return (
    event === 'assistant.completed' ||
    event === 'assistant.cancelled' ||
    event === 'assistant.failed' ||
    event === 'conversation.operation.failed'
  );
}


function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function errorCode(value: unknown): string {
  return value && typeof value === 'object' && 'code' in value
    ? String((value as { code: unknown }).code)
    : 'remote_request_failed';
}

function errorMessage(value: unknown): string {
  const code = errorCode(value);
  const messages: Record<string, string> = {
    remote_conversation_not_found: '会话已不存在',
    remote_command_expired: expiredCommandNotice,
    remote_control_epoch_conflict: '会话控制状态已变化，请刷新后重新操作。',

    remote_client_closed: '连接被重置，正在恢复。',
    remote_transport_closed: '连接已关闭，正在恢复。',
    remote_transport_error: '安全连接暂时不可用，正在重连。',

    remote_response_too_large: 'Desktop 返回的数据过大，当前请求未完成；连接仍保留。',
    remote_response_invalid: 'Desktop 返回的数据格式异常，当前请求未完成；连接仍保留。',
    remote_all_paired_endpoints_unreachable: '已配对的连接地址暂不可用，请确认 Desktop 远程服务仍在运行。',
    remote_request_timeout: 'Desktop 响应超时，请稍后重试。',
  };
  return messages[code] || (value instanceof Error ? value.message : String(value));
}

function mergeById<T extends Record<K, string>, K extends keyof T>(
  left: T[],
  right: T[],
  key: K,
): T[] {
  const result = new Map<string, T>();
  for (const item of [...left, ...right]) {
    result.set(item[key], item);
  }
  return [...result.values()];
}

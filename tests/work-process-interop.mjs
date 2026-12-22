// Run in the Mobile checkout: node --test tests/work-process-interop.mjs
// Set ANYWHERE_DESKTOP for a non-default Desktop checkout path.
// Node 24+ supplies built-in SQLite and TypeScript type stripping. No live model/device.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL, fileURLToPath} from 'node:url'
import test from 'node:test'
import mobileContract from '../packages/remote-contract/index.cjs'
import {decodeStructuredPage} from '../src/remote/structuredContent.ts'
import {projectTimeline, workElapsed} from '../src/components/conversationTimeline.ts'

const desktop = process.env.ANYWHERE_DESKTOP || fileURLToPath(new URL('../../desktop', import.meta.url))
const desktopImport = relative => import(pathToFileURL(path.join(desktop, relative)).href)
const {createConversation, loadRemoteConversationPage} = await desktopImport('main/core/conversationStore.js')
const {structuredPage} = await desktopImport('main/core/remote/contentBlocks.js')
const {createRemoteConversationMediaService} = await desktopImport('main/core/remote/conversationMedia.js')
const {createRemoteSessionManager} = await desktopImport('main/core/remote/sessionManager.js')
const {projectWorkProcess} = await desktopImport('render/window/utils/workProcess.mjs')

const deviceId = 'mobile-interop-reader-fixture'
const t0 = Date.UTC(2026, 0, 2, 3, 4, 5)
const ui = (id, role, content, extra = {}) => ({role, content, storageId: 'canonical-' + id, uiStorageId: 'ui-' + id, ...extra})
const media = {type: 'image_url', image_url: {url: 'data:image/png;base64,' + Buffer.from('fixture image').toString('base64'), detail: 'high'}}
const hasText = ({payload}) => typeof payload.content === 'string' ? !!payload.content.trim()
  : !!payload.content?.some?.(block => typeof block.text === 'string' && !!block.text.trim())
const rowIds = rows => rows.map(row => [row.kind, row.entries.map(msg => msg.uiMessageId)])

test('Desktop SQLite and structured wire history drive the Mobile grouping without changing original ids', async () => {
  const dirPath = await fs.mkdtemp(path.join(os.tmpdir(), 'anywhere-work-interop-'))
  try {
    const messages = [
      ui('compact', 'compaction', 'summary', {summary: 'summary', snapshotId: 'checkpoint-fixture'}),
      ui('first-user', 'user', ['question', media]),
      ui('first-work', 'assistant', 'Working', {reasoning_content: 'provider display summary', answerStage: 'process', startTime: t0, endTime: t0 + 3500}),
      ui('first-final', 'assistant', 'Final A', {answerStage: 'final', startTime: t0 + 3500, endTime: t0 + 4000}),
      ui('cancelled-user', 'user', 'First question during a text stream'),
      ui('cancelled-partial', 'assistant', 'A partial sentence before being interrupted',
        {answerStage: 'process', status: 'cancelled', startTime: t0 + 4500, endTime: t0 + 5500}),
      ui('next-user', 'user', 'Please check both files'),
      ui('work-before-insertion', 'assistant', 'Checking two files', {answerStage: 'process', startTime: t0 + 6000, endTime: t0 + 10000}),
      ui('tool-image', 'user', [{type: 'text', text: 'Image tool output'}, media], {origin: 'view_image', sourceToolCallId: 'call-image'}),
      ui('tool-pdf', 'user', [{type: 'file', name: 'fixture.pdf', file_data: 'data:application/pdf;base64,JVBERg=='}], {origin: 'view_pdf', sourceToolCallId: 'call-pdf'}),
      ui('interruption', 'user', [{type: 'text', text: 'Please prioritize page 2'}, media]),
      ui('work-after-insertion', 'assistant', 'Reading page 2', {answerStage: 'process', startTime: t0 + 24000, endTime: t0 + 32000}),
      // Keep an unmarked historical assistant as a legacy compatibility case.
      ui('last-final', 'assistant', 'Final C', {startTime: t0 + 32500, endTime: t0 + 34000})
    ]
    const {descriptor: {conversationId}} = await createConversation({
      dirPath, title: 'Work process fixture', sessionData: {fullHistory: messages, chat_show: messages}
    })
    const registry = createRemoteConversationMediaService()
    const desktopPage = await loadRemoteConversationPage({
      dirPath, conversationId, registerMedia: source => registry.register({deviceId, conversationId, source}),
    })
    const {messages: decoded} = decodeStructuredPage(JSON.parse(JSON.stringify(structuredPage(desktopPage))))
    const lookup = Object.fromEntries(decoded.map(message => [message.uiMessageId, message]))
    const parsedIds = decoded.map(msg => msg.uiMessageId)
    assert.deepEqual(parsedIds, messages.map(entry => entry.uiStorageId))
    assert.deepEqual(decoded.map(msg => msg.messageId), messages.map(entry => entry.storageId))
    assert.equal(lookup['ui-first-work'].payload.reasoningContent, 'provider display summary')
    assert.match(JSON.stringify(lookup['ui-tool-image'].payload.content), /anywhere-media:/)
    assert.match(JSON.stringify(lookup['ui-tool-pdf'].payload.content), /fixture.pdf/)
    assert.doesNotMatch(JSON.stringify(decoded), /;base64,/)
    const rows = projectTimeline(decoded, hasText, '', false)
    const expected = [
      ['work', ['ui-compact']],
      ['message', ['ui-first-user']],
      ['work', ['ui-first-work']],
      ['message', ['ui-first-final']],
      ['message', ['ui-cancelled-user']],
      ['work', ['ui-cancelled-partial']],
      ['message', ['ui-next-user']],
      ['work', ['ui-work-before-insertion', 'ui-tool-image', 'ui-tool-pdf']],
      ['message', ['ui-interruption']],
      ['work', ['ui-work-after-insertion']],
      ['message', ['ui-last-final']]
    ]
    assert.deepEqual(rowIds(rows), expected)
    const desktopRows = projectWorkProcess(messages.map((message, index) => ({
      index, message: {...message, id: message.uiStorageId},
    })), '').rows
    assert.deepEqual(desktopRows.map(row => [row.kind, row.kind === 'work' ?
      row.items.map(item => item.message.uiStorageId) : [row.message.uiStorageId]]), expected,
    'the same interruption and final boundaries appear on Desktop and Mobile')

    assert.deepEqual(decoded.map(msg => msg.uiMessageId), parsedIds, 'projecting must not reorder transfer data')
    assert.equal(workElapsed([lookup['ui-first-work']], false, t0 + 60000), '3 秒')
    assert.equal(workElapsed([lookup['ui-first-work']], true, t0 + 6000), '6 秒')
    const historical = {...lookup['ui-first-work'], payload: {...lookup['ui-first-work'].payload, startTime: undefined, endTime: undefined, timestamp: '', completedTimestamp: ''}}
    assert.equal(workElapsed([historical], false, t0 + 60000), '')
    const last = lookup['ui-last-final']
    assert.equal(projectTimeline(decoded, hasText, last.uiMessageId, true).at(-1)?.kind, 'message', 'streaming content stays in the body')
    const withTool = decoded.map(message => message.uiMessageId === last.uiMessageId
      ? {...message, payload: {...message.payload, toolCalls: [{id: 'stream-tool', name: 'inspect', status: 'executing'}]}} : message)
    assert.equal(projectTimeline(withTool, hasText, last.uiMessageId, true).at(-1)?.kind, 'work', 'a tool call moves streaming content into work')
  } finally {
    await fs.rm(dirPath, {recursive: true, force: true})
  }
})

test('choice ownership, idempotency and stale event isolation use the real Desktop session manager', async () => {
  const cid = 'conversation-work-process-fixture'
  const windowRef = 'window-work-process-fixture'
  const requestId = 'request-work-process-fixture-1'
  const toolCallId = 'call-work-process-choice'
  const commands = []
  const events = []
  let deferCancelDispatch = false
  const renderer = (event, payload, id = requestId, conversationId = cid, ref = windowRef) =>
    manager.handleRendererEvent({windowRef: ref, payload: {conversationId, requestId: id, event, payload}})
  const manager = createRemoteSessionManager({
    getConfig: async () => ({config: {webdav: {localChatPath: 'fixture-only'}}}),
    openConversation: async () => ({descriptor: {conversationId: cid, title: 'Fixture'}, sessionData: {CODE: 'Fixture'}}),
    listWindows: () => [{id: windowRef, type: 'window', conversationId: cid, rendererReady: true, leasePending: false, remoteHidden: false}],
    getWindowByRef: () => ({isDestroyed: () => false}),
    revealRemoteConversationWindow: () => ({ok: true}),
    openWindow: async () => { throw new Error("existing window should be reused"); },
    dispatchRemoteCommandToWindow: async (_ref, command) => {
      commands.push(command)
      if (command.type === 'conversation.cancel') {
        assert.ok(manager.listSendQueue({deviceId, params: {conversationId: cid}}).items.some(item => item.requestId === command.requestId), 'enqueue succeeds before requesting cancellation')
        if (deferCancelDispatch) return {ok: false}
      }
      if (command.type === 'conversation.mobile.takeover') renderer('conversation.mobile.control.result', {ok: true, controlEpoch: command.controlEpoch}, command.requestId)
      if (command.type === 'conversation.mobile.handoff') renderer('conversation.handoff.control.result', {ok: true, controlEpoch: command.controlEpoch}, command.requestId)
      if (command.type === 'remote.shutdown') renderer('conversation.shutdown.result', {ok: true}, command.requestId)
      return {ok: true}
    },
    broadcastToDevice: (recipient, event, payload) => events.push({recipient, event, payload}),
    readinessTimeoutMs: 100,
  })
  const params = {conversationId: cid}
  const read = (device = deviceId) => manager.runtimeSnapshot({deviceId: device, params}).pendingChoices
  const submit = (device = deviceId, choices = ['Select one']) => manager.submitChoice({
    deviceId: device, params: {...params, toolCallId, responses: [{questionIndex: 0, type: 'options', selected: choices}]},
  })
  const payload = {toolCallId, questions: [{question: 'Which page?', options: [{label: 'Select one'}, {label: 'Select two'}]}]}
  try {
    await manager.takeover({deviceId, params})
    await manager.send({deviceId, requestId, params: {...params, text: 'Fixture request'}})
    renderer('assistant.started', {})
    const runtime = manager.runtimeSnapshot({deviceId, params})
    assert.equal(mobileContract.validateRuntime(runtime).supportsSendInterrupt, true)
    const {supportsSendInterrupt, ...legacyRuntime} = runtime
    assert.equal(mobileContract.validateRuntime(legacyRuntime).supportsSendInterrupt, undefined)
    renderer('assistant.delta', {segmentId: 'segment-one', uiMessageId: 'ui-1', textDelta: 'Initial text', startTime: t0})
    assert.equal(events.at(-1).payload.startTime, t0)
    assert.equal(manager.getRequest({deviceId, params: {requestId}}).startTime, t0)
    renderer('assistant.delta', {segmentId: 'segment-two', uiMessageId: 'ui-2', textDelta: 'After tool', startTime: -1})
    assert.equal(events.at(-1).payload.startTime, undefined, 'placeholder times are not sent')
    assert.equal(manager.getRequest({deviceId, params: {requestId}}).startTime, undefined, 'a new segment cannot inherit the old clock')
    const queuedIds = ['request-work-process-interjection-1', 'request-work-process-interjection-2']
    for (const [index, queued] of queuedIds.entries()) {
      const text = 'Supplementary input #' + index
      await manager.send({deviceId, requestId: queued, params: {...params, text}})
      const handoff = await renderer('conversation.queue.drain', {})
      assert.equal(handoff.ok, true)
      assert.deepEqual(handoff.items, [{requestId: queued, text, uploadIds: []}])
      assert.deepEqual((await renderer('conversation.queue.drain', {})).items, [], 'a claimed interjection cannot be replayed')
      assert.equal(renderer('conversation.queue.appended', {revision: index + 1}, queued).ok, true)
      assert.equal(manager.getRequest({deviceId, params: {requestId: queued}}).terminal, true)
      assert.equal(manager.getRequest({deviceId, params: {requestId}}).terminal, false)
    }
    assert.equal(commands.filter(command => command.type === 'conversation.send').length, 1, 'same in-flight writer keeps running')
    assert.equal(commands.filter(command => command.type === 'conversation.cancel').length, 0, 'legacy send only queues')
    const staleInterjection = 'request-work-process-stale-interrupt'
    assert.equal((await manager.send({deviceId, requestId: staleInterjection,
      params: {...params, text: 'Too late to interrupt old turn', interruptRequestId: 'stale-request-id'}})).queued, true)
    assert.equal(commands.filter(command => command.type === 'conversation.cancel').length, 0, 'a stale target must not stop the active turn')
    manager.removeQueuedSend({deviceId, params: {...params, requestId: staleInterjection}})
    await assert.rejects(manager.send({deviceId: 'foreign-device-work-fixture', requestId: 'request-work-process-foreign-interrupt',
      params: {...params, text: 'No takeover', interruptRequestId: requestId}}), {code: 'remote_conversation_controlled_by_other_device'})
    assert.equal(commands.filter(command => command.type === 'conversation.cancel').length, 0)
    assert.equal(renderer('conversation.choice.required', payload, 'unknown-request').ok, false)
    assert.equal(renderer('conversation.choice.required', payload, requestId, 'other-conversation').ok, false)
    assert.equal(renderer('conversation.choice.required', payload, requestId, cid, 'other-window').ok, false)
    assert.deepEqual(read(), [])
    assert.equal(renderer('conversation.choice.required', payload).ok, true)
    assert.equal(renderer('conversation.choice.required', payload).ok, true)
    assert.deepEqual(read().map(choice => choice.toolCallId), [toolCallId])
    assert.deepEqual(read('foreign-device-work-fixture'), [])
    await assert.rejects(submit('foreign-device-work-fixture'), {code: 'remote_conversation_controlled_by_other_device'})
    await assert.rejects(submit(deviceId, ['Not a valid option']), {code: 'remote_choice_invalid'})
    await submit()
    await assert.rejects(submit(), {code: 'remote_choice_not_pending'})
    assert.equal(commands.filter(command => command.type === 'conversation.choice.submit').length, 1)
    assert.deepEqual(read(), [])
    const interjection = 'request-work-process-interrupt'
    const request = {deviceId, requestId: interjection, params: {...params, text: 'Interrupt this request', interruptRequestId: requestId}}
    deferCancelDispatch = true
    assert.equal((await manager.send(request)).queued, true, 'an IPC refusal cannot discard a reserved send')
    assert.deepEqual(commands.filter(command => command.type === 'conversation.cancel'), [{
      type: 'conversation.cancel', requestId: interjection, targetRequestId: requestId, conversationId: cid, reason: 'interjection',
    }])
    assert.equal((await manager.send(request)).duplicate, true)
    assert.equal(commands.filter(command => command.type === 'conversation.cancel').length, 1, 'idempotent retry must not interrupt again')
    assert.equal(manager.getRequest({deviceId, params: {requestId: interjection}}).event, 'conversation.queue.pending')
    renderer('assistant.cancelled', {})
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(commands.at(-1).requestId, interjection, 'next sends keep FIFO following source termination')
    assert.equal(renderer('conversation.choice.required', payload).ok, false)
    renderer('assistant.completed', {}, interjection)
    assert.deepEqual(read(), [])
  } finally {
    await manager.closeAll()
  }
})

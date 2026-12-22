import React, {useEffect, useState} from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {Platform, Pressable, ScrollView, Text} from 'react-native';
import {ConversationMessageList, MessageLayoutInteractionContext, type ConversationMessageListHandle} from '../src/components/ConversationMessageList';
import type {RemoteMessage} from '../src/remote/api';
import {useConversationReadingTail} from '../src/components/useConversationReadingTail';

import {ConversationMarkdown} from '../src/components/ConversationMarkdown';
import {directoryMessage} from '../test-fixtures/directoryTree';

const mockScrollTo = jest.fn();
jest.mock('react-native/Libraries/Components/ScrollView/ScrollView', () => {
  const R = require('react');
  return {__esModule: true, default: R.forwardRef((props: any, ref: any) => {
    R.useImperativeHandle(ref, () => ({scrollTo: mockScrollTo}));
    return R.createElement('MockScrollView', props, props.children);
  })};
});

function message(index: number): RemoteMessage {
  return {messageId: `storage-${index}`, uiMessageId: `ui-${index}`, order: index, role: 'assistant',
    payload: {content: `tail-fixture-${index}`, reasoningContent: '', toolCalls: [], timestamp: '', completedTimestamp: '', summary: '', summaryPrefix: '', aiName: '', voiceName: '', status: ''}};
}

function ExpandingRow({message: row, unmount}: {message: RemoteMessage; unmount: (id: string) => void}) {
  const [open, setOpen] = useState(false);
  const beforeLayoutChange = React.useContext(MessageLayoutInteractionContext);
  useEffect(() => () => unmount(row.uiMessageId), [row.uiMessageId, unmount]);
  return <>
    <Text>{row.payload.content as string}</Text>
    {row.order === 0 ? <Pressable accessibilityLabel="expand-first-tool" onPress={() => { beforeLayoutChange(); setOpen(current => !current); }}><Text>Expand fixture tool</Text></Pressable> : null}
    {open ? <ScrollView accessibilityLabel="inner-tool-scroll" nestedScrollEnabled style={{height: 184, flexGrow: 0}}><Text>{'safe-detail\n'.repeat(100)}</Text></ScrollView> : null}
  </>;
}

let frames: Map<number, () => void>;
let sequence = 0;
beforeEach(() => {
  frames = new Map();
  mockScrollTo.mockClear();
  jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(callback => { const id = ++sequence; frames.set(id, () => callback(0)); return id; });
  jest.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(id => { if (id != null) frames.delete(id); });
});
afterEach(() => jest.restoreAllMocks());
async function flushFrames() {
  await act(async () => { const batch = [...frames.values()]; frames.clear(); batch.forEach(callback => callback()); });
}

async function fixture(count = 80) {
  const rows = Array.from({length: count}, (_, index) => message(index));
  const handle = React.createRef<ConversationMessageListHandle>();
  const unmount = jest.fn();
  const pinned = jest.fn();
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(<ConversationMessageList ref={handle} messages={rows} onPinnedChange={pinned} renderMessage={row => <ExpandingRow message={row} unmount={unmount} />} />); });
  const outer = () => root.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === '聊天消息列表')!;
  const rowHost = (index: number) => root.root.findAll(node => node.props.testID === `message-row-ui-${index}` && typeof node.props.onLayout === 'function')[0];
  await act(async () => {
    outer().props.onLayout({nativeEvent: {layout: {height: 500}}});
    for (let index = 0; index < count; index += 1) rowHost(index).props.onLayout({nativeEvent: {layout: {y: index * 100, height: 100}}});
    outer().props.onContentSizeChange(390, count * 100);
  });
  return {root, handle, unmount, pinned, rows, outer, rowHost};
}

test('request loading is a footer, never a message or navigation row, and keeps history mounted', async () => {
 const rows = [message(0), message(1)]; const unmount = jest.fn(); let root!: TestRenderer.ReactTestRenderer;
 const render = (loading: boolean) => <ConversationMessageList messages={rows} renderMessage={row => <ExpandingRow message={row} unmount={unmount} />} onPinnedChange={() => {}} footer={loading ? <Text testID="request-footer">loading-fixture</Text> : null} />;
 await act(async () => {root = TestRenderer.create(render(false));});
 const row = root.root.findAll(node => node.props.testID === 'message-row-ui-1' && node.props.onLayout)[0];
 await act(async () => root.update(render(true)));
 const outer = root.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === '聊天消息列表')!;
 expect(outer.findAllByType(Text).map(node => node.props.children)).toContain('loading-fixture');
 expect(root.root.findAll(node => node.props.testID === 'message-row-ui-1' && node.props.onLayout)[0]).toBe(row);
 expect(root.root.findByType(ConversationMessageList).props.messages).toBe(rows);
 await act(async () => root.update(render(false)));
 expect(root.root.findAllByType(Text).some(node => node.props.children === 'loading-fixture')).toBe(false);
 expect(unmount).not.toHaveBeenCalled();
 await act(async () => root.unmount());
});


test('loads earlier history when the user scrolls to the top, not on initial layout', async () => {
 const onOlder = jest.fn(); let root!: TestRenderer.ReactTestRenderer;
 await act(async () => {root = TestRenderer.create(<ConversationMessageList messages={[message(1)]} renderMessage={row => <Text>{String(row.payload.content)}</Text>} onPinnedChange={() => {}} hasOlder onOlder={onOlder} />);});
 const outer = root.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === '聊天消息列表')!;
 const event = {nativeEvent: {contentOffset: {y: 1600}, layoutMeasurement: {height: 400}, contentSize: {height: 2000}}};
 await act(async () => outer.props.onScroll(event)); expect(onOlder).not.toHaveBeenCalled();
 await act(async () => {outer.props.onScrollBeginDrag(); outer.props.onScroll(event);}); expect(onOlder).toHaveBeenCalledTimes(1);
 await act(async () => root.unmount());
});


test('the supplied directory code block cannot replace the following loaded messages or navigation targets', async () => {
  const rows = Array.from({length: 8}, (_, index) => message(index));
  rows[0] = {...rows[0], payload: {...rows[0].payload, content: directoryMessage}};
  const handle = React.createRef<ConversationMessageListHandle>();
  const request = jest.fn();
  let root!: TestRenderer.ReactTestRenderer;
  const renderMessage = (row: RemoteMessage) => <ConversationMarkdown value={String(row.payload.content)} desktopId="fixture" conversationId="fixture-conversation" request={request} />;
  await act(async () => {root = TestRenderer.create(<ConversationMessageList ref={handle} messages={rows} onPinnedChange={() => {}} renderMessage={renderMessage} />);});
  const outer = root.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === '聊天消息列表')!;
  const tail = root.root.findAll(node => node.props.testID === 'message-row-ui-7' && node.props.onLayout)[0];
  await act(async () => {
    outer.props.onLayout({nativeEvent: {layout: {height: 500}}});
    rows.forEach((row, index) => root.root.findAll(node => node.props.testID === `message-row-${row.uiMessageId}` && node.props.onLayout)[0].props.onLayout({nativeEvent: {layout: {y: index === 0 ? 0 : 450 + (index - 1) * 100, height: index === 0 ? 450 : 100}}}));
    outer.props.onContentSizeChange(390, 1150);
  });
  await flushFrames();
  for (let index = 1; index < 8; index++) expect(JSON.stringify(root.toJSON())).toContain(`tail-fixture-${index}`);
  await act(async () => {handle.current!.top(); handle.current!.adjacent(1);});
  expect(mockScrollTo).toHaveBeenLastCalledWith({y: 200, animated: true});
  await act(async () => handle.current!.bottom());
  expect(mockScrollTo).toHaveBeenLastCalledWith({y: 0, animated: true});
  await act(async () => root.update(<ConversationMessageList ref={handle} messages={[...rows, message(8)]} onPinnedChange={() => {}} renderMessage={renderMessage} />));
  expect(root.root.findAll(node => node.props.testID === 'message-row-ui-7' && node.props.onLayout)[0]).toBe(tail);
  expect(JSON.stringify(root.toJSON())).toContain('tail-fixture-8');
  expect(request).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});


test('all loaded rows remain mounted when expanding an earlier tool; measured tail stays navigable', async () => {
  const f = await fixture();
  await flushFrames();
  await act(async () => {
    f.outer().props.onScrollBeginDrag();
    f.outer().props.onScroll({nativeEvent: {contentOffset: {y: 7250}, layoutMeasurement: {height: 500}, contentSize: {height: 8000}}});
    f.outer().props.onScrollEndDrag();
  });
  mockScrollTo.mockClear();
  const tailBefore = f.rowHost(79);
  await act(async () => f.root.root.findAll(node => node.props.accessibilityLabel === 'expand-first-tool' && node.props.onPress)[0].props.onPress());
  await act(async () => {
    f.rowHost(0).props.onLayout({nativeEvent: {layout: {y: 0, height: 284}}});
    for (let index = 1; index < 80; index += 1) f.rowHost(index).props.onLayout({nativeEvent: {layout: {y: index * 100 + 184, height: 100}}});
    f.outer().props.onContentSizeChange(390, 8184);
  });
  await flushFrames();
  expect(f.rowHost(79)).toBe(tailBefore);
  expect(f.root.root.findAllByType(Text).some(node => node.props.children === 'tail-fixture-79')).toBe(true);
  expect(f.unmount).not.toHaveBeenCalled();
  expect(mockScrollTo).not.toHaveBeenCalled(); // Growth above the anchor leaves its native tail offset unchanged.
  await act(async () => f.handle.current!.adjacent(1));
  expect(mockScrollTo).toHaveBeenLastCalledWith({y: 7200, animated: true});
  await act(async () => f.handle.current!.bottom());
  expect(mockScrollTo).toHaveBeenLastCalledWith({y: 0, animated: true});
  const inner = f.root.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === 'inner-tool-scroll')!;
  expect(inner.props.style).toMatchObject({height: 184, flexGrow: 0});
  expect(inner.props.nestedScrollEnabled).toBe(true);
  expect(f.outer().props.nestedScrollEnabled).toBe(true);
  await act(async () => f.root.unmount());
});

test('expansion cancels a queued bottom follow and collapse does not steal reading position', async () => {
  const f = await fixture();
  expect(frames.size).toBe(1); // Initial incoming-content follow is queued.
  await act(async () => f.root.root.findAll(node => node.props.accessibilityLabel === 'expand-first-tool' && node.props.onPress)[0].props.onPress());
  expect(f.pinned).toHaveBeenLastCalledWith(false);
  await act(async () => {
    f.rowHost(0).props.onLayout({nativeEvent: {layout: {y: 0, height: 284}}});
    for (let i = 1; i < 80; i++) f.rowHost(i).props.onLayout({nativeEvent: {layout: {y: i * 100 + 184, height: 100}}});
    f.outer().props.onContentSizeChange(390, 8184);
  });
  await flushFrames();
  expect(mockScrollTo).not.toHaveBeenCalled();
  await act(async () => f.root.root.findAll(node => node.props.accessibilityLabel === 'expand-first-tool' && node.props.onPress)[0].props.onPress());
  await act(async () => {
    f.rowHost(0).props.onLayout({nativeEvent: {layout: {y: 0, height: 100}}});
    for (let i = 1; i < 80; i++) f.rowHost(i).props.onLayout({nativeEvent: {layout: {y: i * 100, height: 100}}});
    f.outer().props.onContentSizeChange(390, 8000);
  });
  await flushFrames();
  expect(mockScrollTo).not.toHaveBeenCalled();
  expect(f.unmount).not.toHaveBeenCalled();
  expect(f.rowHost(79)).toBeTruthy();
  await act(async () => f.root.unmount());
});

test('navigation animation does not capture an intermediate reading anchor before expanding', async () => {
  const f = await fixture(10);
  await flushFrames();
  await act(async () => f.handle.current!.top());
  await act(async () => f.handle.current!.adjacent(1));
  expect(mockScrollTo).toHaveBeenLastCalledWith({y: 400, animated: true});
  await act(async () => {
    f.outer().props.onMomentumScrollBegin();
    f.outer().props.onScroll({nativeEvent: {contentOffset: {y: 460}, layoutMeasurement: {height: 500}, contentSize: {height: 1000}}});
    f.outer().props.onScroll({nativeEvent: {contentOffset: {y: 400}, layoutMeasurement: {height: 500}, contentSize: {height: 1000}}});
    f.outer().props.onMomentumScrollEnd();
  });
  mockScrollTo.mockClear();
  await act(async () => f.root.root.findAll(node => node.props.accessibilityLabel === 'expand-first-tool' && node.props.onPress)[0].props.onPress());
  await act(async () => {
    f.rowHost(0).props.onLayout({nativeEvent: {layout: {y: 0, height: 284}}});
    for (let index = 1; index < 10; index += 1) f.rowHost(index).props.onLayout({nativeEvent: {layout: {y: 184 + index * 100, height: 100}}});
    f.outer().props.onContentSizeChange(390, 1184);
  });
  await flushFrames();
  expect(mockScrollTo).not.toHaveBeenCalled(); // The expanded row is above the visible reading anchor.
  await act(async () => f.root.unmount());
});


test('bottom navigation animation keeps follow enabled instead of simulating a user scroll away', async () => {
  const f = await fixture(10);
  await flushFrames();
  await act(async () => f.handle.current!.top());
  mockScrollTo.mockClear();
  await act(async () => f.handle.current!.bottom());
  await act(async () => {
    f.outer().props.onMomentumScrollBegin();
    f.outer().props.onScroll({nativeEvent: {contentOffset: {y: 300}, layoutMeasurement: {height: 500}, contentSize: {height: 1000}}});
    f.outer().props.onScroll({nativeEvent: {contentOffset: {y: 0}, layoutMeasurement: {height: 500}, contentSize: {height: 1000}}});
    f.outer().props.onMomentumScrollEnd();
    f.outer().props.onContentSizeChange(390, 1100);
  });
  await flushFrames();
  expect(f.pinned).toHaveBeenLastCalledWith(true);
  expect(mockScrollTo.mock.calls).toEqual([[{y: 0, animated: true}]]);
  await act(async () => f.root.unmount());
});


test('prepending loaded older history anchors the same visible real message', async () => {
  const f = await fixture(6);
  await flushFrames();
  await act(async () => {
    f.outer().props.onScrollBeginDrag();
    f.outer().props.onScroll({nativeEvent: {contentOffset: {y: 220}, layoutMeasurement: {height: 300}, contentSize: {height: 600}}});
    f.outer().props.onScrollEndDrag();
  });
  mockScrollTo.mockClear();
  const before = f.rowHost(3);
  const older = {...message(-1), uiMessageId: 'older-ui'};
  await act(async () => f.root.update(<ConversationMessageList ref={f.handle} messages={[older, ...f.rows]} onPinnedChange={f.pinned} renderMessage={row => <ExpandingRow message={row} unmount={f.unmount} />} />));
  await act(async () => {
    for (let index = 0; index < 6; index += 1) f.rowHost(index).props.onLayout({nativeEvent: {layout: {y: 100 + index * 100, height: 100}}});
    f.outer().props.onContentSizeChange(390, 700);
  });
  await flushFrames();
  expect(mockScrollTo).not.toHaveBeenCalled(); // Prepending older history keeps the same physical offset.
  expect(f.rowHost(3)).toBe(before);
  expect(f.unmount).not.toHaveBeenCalled();
  await act(async () => f.root.unmount());
});

test('open pins natively with no scroll commands across alternating history, formula and media sizes', async () => {
  const f = await fixture(12);
  const outer = f.outer();
  for (const height of [1200, 2260, 1480, 2240, 2340]) {
    await act(async () => {
      outer.props.onContentSizeChange(320, height);
      outer.props.onMomentumScrollBegin(); // Android may emit this without a user drag.
      outer.props.onScroll({nativeEvent: {contentOffset: {y: 0}, layoutMeasurement: {height: 500}, contentSize: {height}}});
      outer.props.onMomentumScrollEnd();
    });
    await flushFrames();
  }
  expect(mockScrollTo).not.toHaveBeenCalled();
  expect(f.pinned).not.toHaveBeenCalled();
  await act(async () => f.root.unmount());
});

test('a reader who scrolled up keeps their anchor when content below it changes', async () => {
  const f = await fixture(12);
  await flushFrames();
  await act(async () => {
    f.outer().props.onScrollBeginDrag();
    f.outer().props.onScroll({nativeEvent: {contentOffset: {y: 500}, layoutMeasurement: {height: 500}, contentSize: {height: 1200}}});
    f.outer().props.onScrollEndDrag();
    f.outer().props.onContentSizeChange(320, 1470);
  });
  await flushFrames();
  expect(mockScrollTo).toHaveBeenLastCalledWith({y: 770, animated: false});
  await act(async () => f.root.unmount());
});

test('Android applies a reading anchor in the content-size layout turn without a deferred frame', async () => {
  const original = Platform.OS;
  Object.defineProperty(Platform, 'OS', {value: 'android', configurable: true});
  try {
    const f = await fixture(12);
    await flushFrames();
    await act(async () => {
      f.outer().props.onScrollBeginDrag();
      f.outer().props.onScroll({nativeEvent: {contentOffset: {y: 500}, layoutMeasurement: {height: 500}, contentSize: {height: 1200}}});
      f.outer().props.onScrollEndDrag();
    });
    mockScrollTo.mockClear();
    await act(async () => f.outer().props.onContentSizeChange(320, 1470));
    expect(mockScrollTo).toHaveBeenLastCalledWith({y: 770, animated: false});
    await act(async () => f.root.unmount());
  } finally {
    Object.defineProperty(Platform, 'OS', {value: original, configurable: true});
  }
});

test('at native offset 500, tail growth/shrink/regrowth needs no anchor correction until intentional latest', async () => {
  const base = Array.from({length:12}, (_, index) => message(index));
  const handle = React.createRef<ConversationMessageListHandle>();
  const renderRow = (row: RemoteMessage) => <Text>{String(row.payload.content)}</Text>;
  const patch = (row: RemoteMessage, lines: number) => ({...row, payload: {...row.payload, content: 'live\n'.repeat(lines)}});
  function Buffered({rows, loading}: {rows: RemoteMessage[]; loading: boolean}) {
    const shown = useConversationReadingTail(rows, {loading, preview:'', localSends:[], queuedSends:[], detachedChoices:[]}, 'ui-11');
    return <ConversationMessageList ref={handle} messages={shown.rows} onPinnedChange={shown.onPinnedChange} renderMessage={renderRow}
      footer={shown.tail.loading ? <Text>fixed loading footer</Text> : null} />;
  }
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {root = TestRenderer.create(<Buffered rows={base} loading />);});
  const scroll = () => root.root.findAllByType(ScrollView).find(node => node.props.accessibilityLabel === '聊天消息列表')!;
  const list = () => root.root.findByType(ConversationMessageList);
  await act(async () => {
    base.forEach((row,index) => root.root.findAll(node => node.props.testID === `message-row-${row.uiMessageId}` && node.props.onLayout)[0]
      .props.onLayout({nativeEvent:{layout:{y:100 * index, height:100}}}));
    scroll().props.onLayout({nativeEvent:{layout:{height:500}}});
    scroll().props.onContentSizeChange(390, 1200);
  });
  await flushFrames();
  await act(async () => {
    scroll().props.onScrollBeginDrag();
    scroll().props.onScroll({nativeEvent:{contentOffset:{y:500},layoutMeasurement:{height:500},contentSize:{height:1200}}});
    scroll().props.onScrollEndDrag();
  });
  const stable = list().props.messages;
  const growing = [...base.slice(0,-1), patch(base[11], 28)];
  const next = [...growing, message(12)];
  mockScrollTo.mockClear();
  const updates = [{rows:growing, loading:true}, {rows:growing, loading:false}, {rows:next, loading:true}];
  for (const update of updates) {
    await act(async () => root.update(<Buffered {...update} />));
    await flushFrames();
    expect(list().props.messages).toBe(stable);
    expect(Boolean(list().props.footer)).toBe(true);
    expect(mockScrollTo).not.toHaveBeenCalled();
  }
  // Edits and older history are not the buffered stream.
  const modified = {...next[5], payload:{...next[5].payload, content:'edited history'}};
  const earlier = message(-1);
  const reviewed = [earlier, ...next.slice(0,5), modified, ...next.slice(6)];
  await act(async () => root.update(<Buffered rows={reviewed} loading />));
  expect(list().props.messages).toHaveLength(13);
  expect(list().props.messages[0]).toBe(earlier);
  expect(list().props.messages[6]).toBe(modified);
  expect(list().props.messages.at(-1)).toBe(base[11]);

  await act(async () => handle.current!.bottom(false));
  expect(list().props.messages).toBe(reviewed);
  for (const height of [1470, 1410, 1530]) {
    await act(async () => scroll().props.onContentSizeChange(390,height));
    await flushFrames();
  }
  expect(mockScrollTo.mock.calls).toEqual([[{y:0,animated:false}]]);
  await act(async () => root.unmount());
});

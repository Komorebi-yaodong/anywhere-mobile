import React, {useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState} from 'react';
import {Platform, ScrollView, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent, type StyleProp, type ViewStyle} from 'react-native';
import {createConversationScrollController} from './conversationScroll';

/** Expand/collapse is a reading action, not incoming content to follow. */
export const MessageLayoutInteractionContext = React.createContext<() => void>(() => undefined);

/** Inner detail scrollers freeze the transcript while they own a touch. */
export const MessageNestedScrollContext = React.createContext<{begin: () => void; end: () => void}>({
  begin: () => undefined,
  end: () => undefined,
});

export type ConversationMessageListHandle = {
  top: () => void;
  bottom: (animated?: boolean) => void;
  adjacent: (direction: -1 | 1) => void;
};

type RowLayout = {y: number; height: number};
type Anchor = {id: string; displacement: number};

// Anchor the native scroll origin at the newest edge. Counter-transform the
// *whole* content rather than reversing the array: row y, accessibility order,
// header/footer, and short, top-aligned transcripts stay chronological.
const sheet = StyleSheet.create({
  invert: Platform.OS === 'android' ? {transform: [{scale: -1}]} : {transform: [{scaleY: -1}]},
  fill: {flexGrow: 1},
});
// Mirrors the Android inverted-list scrollbar fix in RN VirtualizedList.
const nativeInvertedProps = {isInvertedVirtualizedList: true};
function fromOppositeEdge(offset: number, height: number, viewport: number) {
  const max = Math.max(0, height - viewport);
  return Math.max(0, Math.min(max, max - offset));
}

/**
 * Mount every ALREADY LOADED row. A dynamic tool/reasoning height must not
 * invalidate a virtual window or leave estimated spacers hiding the tail.
 * Remote history remains paginated; this component never fetches data.
 */
type MessageListProps<Row extends {uiMessageId: string}> = {
  messages: Row[];
  renderMessage: (message: Row) => React.ReactNode;
  header?: React.ReactNode;
  footer?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
  onPinnedChange: (pinned: boolean) => void;
  onOlder?: () => void;
  onUserScroll?: () => void;
  hasOlder?: boolean;
};
function ConversationMessageListView<Row extends {uiMessageId: string}>({messages, renderMessage, header, footer, style, contentContainerStyle, onPinnedChange, onOlder, onUserScroll, hasOlder}: MessageListProps<Row>, ref: React.ForwardedRef<ConversationMessageListHandle>) {
  const host = useRef<ScrollView>(null);
  const rows = useRef(messages);
  rows.current = messages;
  const layouts = useRef(new Map<string, RowLayout>());
  const geometry = useRef({offset: 0, viewport: 0, height: 0, interacting: false});
  const userMomentum = useRef(false);
  const lastScrollViewport = useRef<number | undefined>(undefined);
  const anchor = useRef<Anchor | undefined>(undefined);
  const anchorFrame = useRef<number | undefined>(undefined);
  const navigationTarget = useRef<number | undefined>(undefined);
  const pinnedCallback = useRef(onPinnedChange);
  pinnedCallback.current = onPinnedChange;
  const [nestedScrolls, setNestedScrolls] = useState(0);
  const nestedScroll = useMemo(() => ({
    begin: () => setNestedScrolls(count => count + 1),
    end: () => setNestedScrolls(count => Math.max(0, count - 1)),
  }), []);
  const scroll = useMemo(() => createConversationScrollController({
    scheduler: {request: requestAnimationFrame, cancel: cancelAnimationFrame},
    scrollToEnd: animated => {
      // At native offset zero a changing height already keeps the newest edge
      // pinned. Do not send stale JS offsets for each history/formula/image.
      if (!animated && geometry.current.offset <= 1) return;
      userMomentum.current = false;
      geometry.current.offset = 0;
      navigationTarget.current = animated ? 0 : undefined;
      host.current?.scrollTo({y: 0, animated});
    },
    onPinnedChange: pinned => pinnedCallback.current(pinned),
  }), []);

  const cancelAnchorFrame = useCallback(() => {
    if (anchorFrame.current !== undefined) cancelAnimationFrame(anchorFrame.current);
    anchorFrame.current = undefined;
  }, []);

  const captureAnchor = useCallback(() => {
    const g = geometry.current;
    const offset = fromOppositeEdge(g.offset, g.height, g.viewport);
    const visible = rows.current.find(message => {
      const layout = layouts.current.get(message.uiMessageId);
      return layout && layout.y + layout.height > offset + 1;
    });
    const layout = visible && layouts.current.get(visible.uiMessageId);
    anchor.current = visible && layout ? {id: visible.uiMessageId, displacement: layout.y - offset} : undefined;
  }, []);

  const applyAnchor = useCallback(() => {
    const saved = anchor.current;
    const layout = saved && layouts.current.get(saved.id);
    if (!saved || !layout || scroll.pinned || geometry.current.interacting) return;
    const offset = fromOppositeEdge(layout.y - saved.displacement, geometry.current.height, geometry.current.viewport);
    if (Math.abs(offset - geometry.current.offset) > 1) {
      geometry.current.offset = offset;
      host.current?.scrollTo({y: offset, animated: false});
    }
  }, [scroll]);

  const restoreAnchor = useCallback((immediate = false) => {
    if (scroll.pinned || geometry.current.interacting || !anchor.current) return;
    if (immediate) {
      cancelAnchorFrame();
      applyAnchor();
      return;
    }
    if (anchorFrame.current !== undefined) return;
    anchorFrame.current = requestAnimationFrame(() => {
      anchorFrame.current = undefined;
      applyAnchor();
    });
  }, [applyAnchor, cancelAnchorFrame, scroll]);

  const beforeLayoutChange = useCallback(() => {
    cancelAnchorFrame();
    captureAnchor();
    userMomentum.current = false;
    navigationTarget.current = undefined;
    geometry.current.interacting = false;
    scroll.leaveBottom();
  }, [cancelAnchorFrame, captureAnchor, scroll]);

  const moveTo = useCallback((offset: number) => {
    cancelAnchorFrame();
    scroll.leaveBottom();
    anchor.current = undefined;
    geometry.current.interacting = false;
    userMomentum.current = false;
    geometry.current.offset = fromOppositeEdge(offset, geometry.current.height, geometry.current.viewport);
    navigationTarget.current = geometry.current.offset;
    host.current?.scrollTo({y: geometry.current.offset, animated: true});
  }, [cancelAnchorFrame, scroll]);

  useImperativeHandle(ref, () => ({
    top: () => moveTo(0),
    bottom: (animated = true) => {
      cancelAnchorFrame();
      anchor.current = undefined;
      geometry.current.interacting = false;
      userMomentum.current = false;
      scroll.jumpToBottom(animated);
    },
    adjacent: direction => {
      const currentRows = rows.current;
      if (!currentRows.length) return;
      const g = geometry.current;
      const offset = fromOppositeEdge(g.offset, g.height, g.viewport);
      const visible = currentRows.findIndex(message => {
        const layout = layouts.current.get(message.uiMessageId);
        return layout && layout.y + layout.height > offset + 1;
      });
      const index = Math.max(0, Math.min(currentRows.length - 1, Math.max(0, visible) + direction));
      const layout = layouts.current.get(currentRows[index].uiMessageId);
      if (layout) moveTo(layout.y);
    },
  }), [cancelAnchorFrame, moveTo, scroll]);

  useEffect(() => {
    const ids = new Set(messages.map(message => message.uiMessageId));
    for (const id of layouts.current.keys()) if (!ids.has(id)) layouts.current.delete(id);
    if (anchor.current && !ids.has(anchor.current.id)) captureAnchor();
  }, [captureAnchor, messages]);
  useEffect(() => () => { scroll.dispose(); cancelAnchorFrame(); }, [cancelAnchorFrame, scroll]);

  const beginDrag = () => {
    cancelAnchorFrame();
    navigationTarget.current = undefined;
    geometry.current.interacting = true;
    scroll.beginDrag();
  };
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const {contentOffset, layoutMeasurement, contentSize} = event.nativeEvent;
    const g = geometry.current;
    const sameViewport = lastScrollViewport.current === undefined || Math.abs(lastScrollViewport.current - layoutMeasurement.height) <= 1;
    lastScrollViewport.current = layoutMeasurement.height;
    const userMoved = sameViewport && Math.abs(contentOffset.y - g.offset) >= 0.5;
    if (g.interacting && userMoved) onUserScroll?.();
    g.offset = contentOffset.y;
    g.viewport = layoutMeasurement.height;
    const logical = fromOppositeEdge(contentOffset.y, contentSize.height, layoutMeasurement.height);
    scroll.onScroll(logical, layoutMeasurement.height, contentSize.height, userMoved);
    if (scroll.pinned) {
      anchor.current = undefined;
      cancelAnchorFrame();
    }

    if (g.interacting && logical < 80 && hasOlder) onOlder?.();
    if (navigationTarget.current !== undefined) {
      if (Math.abs(contentOffset.y - navigationTarget.current) > 1) return;
      navigationTarget.current = undefined;
    }
    if (!scroll.pinned && ((g.interacting && userMoved) || !anchor.current)) captureAnchor();
  };
  const endDrag = (event?: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (event) onScroll(event);
    geometry.current.interacting = false;
    scroll.endDrag();
    if (!scroll.pinned) {
      if (!anchor.current) captureAnchor();
      restoreAnchor();
    }
  };

  return <MessageNestedScrollContext.Provider value={nestedScroll}>
    <MessageLayoutInteractionContext.Provider value={beforeLayoutChange}>
    <ScrollView
      ref={host}
      {...nativeInvertedProps}
      accessibilityLabel="聊天消息列表"
      // Selection focus uses untransformed child coordinates in this inverted list.
      scrollsChildToFocus={false}
      scrollEnabled={nestedScrolls === 0}
      style={[style, sheet.invert]}
      contentContainerStyle={[sheet.fill, contentContainerStyle, sheet.invert]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      nestedScrollEnabled
      removeClippedSubviews={false}
      scrollEventThrottle={16}
      onScrollBeginDrag={() => { userMomentum.current = true; beginDrag(); }}
      onScrollEndDrag={endDrag}
      onMomentumScrollBegin={() => { if (userMomentum.current && navigationTarget.current === undefined) beginDrag(); }}
      onMomentumScrollEnd={event => { navigationTarget.current = undefined; if (userMomentum.current) endDrag(event); userMomentum.current = false; }}
      onScroll={onScroll}
      onContentSizeChange={(_width, height) => {
        geometry.current.height = height;
        scroll.onContentSize(height);
        // Apply the new native offset in the same layout turn on Android; a
        // deferred frame lets the inverted list paint at the old offset once.
        restoreAnchor(Platform.OS === 'android');
      }}
      onLayout={event => {
        const height = event.nativeEvent.layout.height;
        geometry.current.viewport = height;
        scroll.onLayout(height);
        restoreAnchor();
      }}
    >
      {header}
      {messages.map(message => <View
        key={message.uiMessageId}
        testID={`message-row-${message.uiMessageId}`}
        collapsable={false}
        onLayout={event => {
          const {y, height} = event.nativeEvent.layout;
          layouts.current.set(message.uiMessageId, {y, height});
          if (Platform.OS !== 'android') restoreAnchor();
        }}
      >{renderMessage(message)}</View>)}
      {footer}
    </ScrollView>
    </MessageLayoutInteractionContext.Provider>
  </MessageNestedScrollContext.Provider>;
}

export const ConversationMessageList = React.forwardRef(ConversationMessageListView) as <Row extends {uiMessageId: string}>(
  props: MessageListProps<Row> & React.RefAttributes<ConversationMessageListHandle>,
) => React.ReactNode;

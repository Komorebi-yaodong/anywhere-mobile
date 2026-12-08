import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {Alert, Animated, Image, Modal, Text, View, type GestureResponderEvent} from 'react-native';

import {ConversationMarkdown, ConversationMediaRefreshContext} from '../src/components/ConversationMarkdown';
import type {RemoteRequest} from '../src/remote/api';

import Video from 'react-native-video';

const mockPlaybackCalls: string[] = [];
jest.mock('react-native-video', () => {
  const R = require('react'); const Native = require('react-native');
  return {__esModule: true, default: R.forwardRef((props: any, ref: any) => {
    R.useImperativeHandle(ref, () => ({
      seek: (position: number) => mockPlaybackCalls.push(`seek:${position}`),
      resume: () => mockPlaybackCalls.push('resume'),
      pause: () => mockPlaybackCalls.push('pause'),
    }));
    return R.createElement(Native.View, props);
  })};
});
jest.mock('../src/services/conversationMediaCache', () => ({getConversationMediaCache: jest.fn(async () => ({uri: 'file:///cache/recording.m4a', mimeType: 'audio/mp4'}))}));



jest.mock('../src/services/remoteImageCache', () => ({
  cacheRemoteHttpsResource: jest.fn(async ({url}: {url: string}) => ({
    uri: url,
    mimeType: '',
    version: 'fixture',
    expiresAt: '',
    byteLength: 1,
  })),
}));

async function render(value: string) {
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    root = TestRenderer.create(
      <ConversationMarkdown
        value={value}
        desktopId="desktop-media-fixture"
        conversationId="conversation-media-fixture-0001"
        request={jest.fn() as RemoteRequest}
      />,
    );
    await Promise.resolve();
  });
  return root;
}

describe('ConversationMarkdown media rendering', () => {

  it('offers retry after a transient image cache failure and renders the same image on retry', async () => {
    const {getConversationMediaCache} = require('../src/services/conversationMediaCache');
    getConversationMediaCache.mockRejectedValueOnce(new Error('synthetic offline'));
    const root = await render('![图片](anywhere-media://opaque_retry_image_0001?type=image)');
    expect(root.root.findAllByType(Text).some(node => node.props.children === '媒体暂不可用')).toBe(true);
    const retry = root.root.findAll(node => node.props.accessibilityLabel === '重试加载媒体' && node.props.onPress)[0];
    await act(async () => retry.props.onPress());
    expect(root.root.findAllByType(Image).some(node => node.props.accessibilityLabel === '聊天图片')).toBe(true);
    await act(async () => root.unmount());
  });

  it('refreshes an expired opaque reference once, without replaying the model request or looping', async () => {
    const {getConversationMediaCache} = require('../src/services/conversationMediaCache');
    getConversationMediaCache.mockRejectedValueOnce(Object.assign(new Error('expired'), {code: 'remote_media_not_found'}));
    const refresh = jest.fn(); const request = jest.fn() as RemoteRequest; let root!: TestRenderer.ReactTestRenderer;
    await act(async () => {root = TestRenderer.create(<ConversationMediaRefreshContext.Provider value={refresh}><ConversationMarkdown value="![image](anywhere-media://expired_image_fixture_0001?type=image)" desktopId="desktop-media-fixture" conversationId="conversation-media-fixture-0001" request={request} /></ConversationMediaRefreshContext.Provider>);});
    expect(refresh).toHaveBeenCalledTimes(1); expect(request).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });


  it('shows audio controls without transport/cache implementation labels', async () => {
    const root = await render('<audio controls src="https://media.example/recording.m4a"></audio>');
    const output = JSON.stringify(root.toJSON());
    expect(output).not.toContain('受限缓存音频'); expect(output).not.toContain('HTTPS 音频'); expect(output).toContain('音频播放');
    await act(async () => root.unmount());
  });

  it.each(['https://media.example/replay.m4a', 'anywhere-media://opaque_audio_fixture_0001?type=audio'])('replays the same audio from the beginning on every completed playback: %s', async uri => {
    mockPlaybackCalls.length = 0;
    const root = await render(`<audio src="${uri}"></audio>`);
    const engine = () => root.root.findByType(Video);
    const press = async (label: string) => act(async () => root.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0].props.onPress());
    await act(async () => engine().props.onLoad({duration: 20}));
    await press('播放音频');
    expect(mockPlaybackCalls).toEqual(['resume']);
    for (let replay = 0; replay < 3; replay++) {
      await act(async () => {engine().props.onProgress({currentTime: 20}); engine().props.onEnd();});
      expect(engine().props.paused).toBe(true);

      await act(async () => engine().props.onProgress({currentTime: 20}));
      const clock = root.root.findAllByType(Text).find(node => Array.isArray(node.props.children) && node.props.children.includes(' / '))!;
      expect(clock.props.children.join('')).toBe('0:00 / 0:20');
      mockPlaybackCalls.length = 0;
      await press('播放音频');
      expect(mockPlaybackCalls).toEqual(['seek:0', 'resume']);
      expect(engine().props.paused).toBe(false);
    }
    mockPlaybackCalls.length = 0;
    await act(async () => engine().props.onProgress({currentTime: 8}));
    await press('暂停音频'); await press('播放音频');
    expect(mockPlaybackCalls).toEqual(['pause', 'resume']);
    await act(async () => root.unmount());
  });


  it('renders HTTPS Markdown image and HTML audio/video with native media views', async () => {
    const root = await render([
      '![angry bird](https://media.example/fixture.png)',
      '<audio controls><source src="https://media.example/fixture.mp3" type="audio/mpeg"></audio>',
      '<video controls><source src="https://media.example/fixture.mp4" type="video/mp4"></video>',
    ].join('\n'));
    const images = root.root.findAllByType(Image);
    const videos = root.root.findAll(node => node.props.controls === false && node.props.source?.uri);
    expect(images).toHaveLength(1);
    expect(images[0].props.source).toEqual({uri: 'https://media.example/fixture.png'});
    expect([...new Set(videos.map(node => node.props.source.uri))]).toEqual([
      'https://media.example/fixture.mp3',
      'https://media.example/fixture.mp4',
    ]);
    expect(root.root.findAllByType(Text).map(node => node.props.children)).not.toContain('!angry bird');
    act(() => root.unmount());
  });

  function imageTouchEvent(...points: Array<[string, number, number]>): GestureResponderEvent {
    return {nativeEvent: {touches: points.map(([identifier, locationX, locationY]) => ({identifier, locationX, locationY}))}} as GestureResponderEvent;
  }

  it('zooms about the pinch center, pans without a jump after lifting a finger, and clamps scale', async () => {
    const writes = jest.spyOn(Animated.Value.prototype, 'setValue');
    const root = await render('![gesture](https://media.example/gesture.png)');
    try {
      await act(async () => root.root.findAllByProps({accessibilityLabel: '打开图片预览'})[0].props.onPress());
      const canvas = root.root.findByProps({accessibilityLabel: '图片预览画布'});
      expect(canvas.props.onStartShouldSetResponder()).toBe(true);
      for (const label of ['缩小图片', '放大图片', '保存当前图片', '关闭图片预览']) {
        expect(root.root.findAllByProps({accessibilityLabel: label})).toHaveLength(0);
      }
      const image = canvas.findAllByType(Image)[0];
      await act(async () => {
        canvas.props.onLayout({nativeEvent: {layout: {width: 400, height: 400}}});
        image.props.onLoad({nativeEvent: {source: {width: 400, height: 400}}});
      });
      const expectTransform = (scale: number, x: number, y: number) => {
        expect(writes.mock.calls.slice(-3).map(([value]) => value)).toEqual([scale, x, y]);
      };
      const one = imageTouchEvent(['a', 200, 160]);
      const pair = imageTouchEvent(['a', 200, 160], ['b', 300, 160]);
      await act(async () => {
        canvas.props.onResponderGrant(one);
        canvas.props.onResponderStart(pair);
        canvas.props.onResponderMove(imageTouchEvent(['a', 150, 160], ['b', 350, 160]));
      });
      expectTransform(2, -50, 40);

      await act(async () => {
        canvas.props.onResponderEnd(imageTouchEvent(['a', 150, 160]));
        canvas.props.onResponderMove(imageTouchEvent(['a', 180, 180]));
      });
      expectTransform(2, -20, 60);

      await act(async () => {
        canvas.props.onResponderStart(imageTouchEvent(['a', 180, 180], ['b', 190, 180]));
        canvas.props.onResponderMove(imageTouchEvent(['a', 100, 180], ['b', 280, 180]));
      });
      expect(writes.mock.calls.at(-3)?.[0]).toBe(4);
      await act(async () => {
        canvas.props.onResponderMove(imageTouchEvent(['a', 184, 180], ['b', 185, 180]));
        canvas.props.onResponderRelease();
      });
      expectTransform(1, 0, 0);
      expect(root.root.findAllByType(Modal)).toHaveLength(1);
    } finally {
      await act(async () => root.unmount());
      writes.mockRestore();
    }
  });

  it('restores fit on double tap, dismisses on single tap or Android back, and resets on reopen', async () => {
    const writes = jest.spyOn(Animated.Value.prototype, 'setValue');
    const root = await render('![gesture](https://media.example/gesture.png)');
    jest.useFakeTimers();
    try {
      const open = () => root.root.findAllByProps({accessibilityLabel: '打开图片预览'})[0].props.onPress();
      const canvas = () => root.root.findByProps({accessibilityLabel: '图片预览画布'});
      const touch = imageTouchEvent(['a', 160, 180]);
      const tap = () => {
        canvas().props.onResponderGrant(touch);
        canvas().props.onResponderRelease();
      };
      await act(async () => open());
      await act(async () => {
        canvas().props.onLayout({nativeEvent: {layout: {width: 400, height: 400}}});
        canvas().props.onResponderGrant(imageTouchEvent(['a', 160, 180], ['b', 240, 180]));
        canvas().props.onResponderMove(imageTouchEvent(['a', 120, 180], ['b', 280, 180]));
        canvas().props.onResponderRelease();
      });
      expect(writes.mock.calls.at(-3)?.[0]).toBe(2);
      await act(async () => {tap(); jest.advanceTimersByTime(120); tap(); jest.advanceTimersByTime(300);});
      expect(writes.mock.calls.slice(-3).map(([value]) => value)).toEqual([1, 0, 0]);
      expect(root.root.findAllByType(Modal)).toHaveLength(1);
      await act(async () => {tap(); jest.advanceTimersByTime(281);});
      expect(root.root.findAllByType(Modal)).toHaveLength(0);
      await act(async () => open());
      await act(async () => canvas().props.onLayout({nativeEvent: {layout: {width: 400, height: 400}}}));
      expect(writes.mock.calls.slice(-3).map(([value]) => value)).toEqual([1, 0, 0]);
      await act(async () => root.root.findByType(Modal).props.onRequestClose());
      expect(root.root.findAllByType(Modal)).toHaveLength(0);
    } finally {
      await act(async () => root.unmount());
      jest.useRealTimers();
      writes.mockRestore();
    }
  });

  it('requires explicit confirmation before exporting a long-pressed image to system pictures', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const {FileSystem} = require('react-native-file-access');
    const root = await render('![save](https://media.example/export.png)');
    const imagePress = root.root.findAll(node => node.props.accessibilityLabel === '打开图片预览')[0];
    await act(async () => imagePress.props.onLongPress());
    expect(alert).toHaveBeenCalledWith('保存图片', expect.any(String), expect.any(Array));
    expect(FileSystem.cpExternal).not.toHaveBeenCalled();
    const actions = alert.mock.calls[0][2] as Array<{text: string; onPress?: () => void}>;
    await act(async () => {
      actions.find(action => action.text === '保存')?.onPress?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(FileSystem.cpExternal).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(/^Anywhere-.*\.png$/), 'images');
    alert.mockRestore();
    act(() => root.unmount());
  });


  it('shows only a document notice for a large legacy extracted file, without mounting media', async () => {
    const root = await render(`file name:fixture.docx\nfile content:\n${'SYNTHETIC_DOCUMENT_BODY'.repeat(30000)}\nfile end`);
    expect(root.root.findAllByType(Image)).toHaveLength(0);
    expect(root.root.findAll(node => node.props.controls === false && node.props.source?.uri)).toHaveLength(0);
    const texts = root.root.findAllByType(Text).map(node => String(node.props.children));
    expect(texts.some(text => text.includes('fixture.docx'))).toBe(true);
    expect(texts.some(text => text.includes('SYNTHETIC_DOCUMENT_BODY'))).toBe(false);
    act(() => root.unmount());
  });


  it('does not render a native player for a direct local file path', async () => {
    const root = await render('<audio src="file:///C:/fixture.mp3"></audio>');
    expect(root.root.findAllByType(Image)).toHaveLength(0);
    expect(root.root.findAll(node => node.props.controls === false && node.props.source?.uri)).toHaveLength(0);
    expect(root.root.findAllByType(View)).toBeTruthy();
    act(() => root.unmount());
  });
});

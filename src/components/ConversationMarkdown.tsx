import {useThemedStyles, useTheme} from './theme';
import {ActivityIndicator} from './ThemedNative';
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  Alert,
  Animated,
  Image,
  Modal,
  Platform,
  requireNativeComponent,
  type GestureResponderEvent,
  type ViewProps,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {Dirs, FileSystem} from 'react-native-file-access';
import Video, {type VideoRef} from 'react-native-video';
import {NativeMarkdown} from './NativeMarkdown';
import {extractedFileNotice} from './conversationFileNotice';

import type {RemoteRequest} from '../remote/api';
import {getConversationMediaCache} from '../services/conversationMediaCache';
import {cacheRemoteHttpsResource} from '../services/remoteImageCache';
import {
  hasRenderableConversationContent,
  parseConversationContent,
  type ConversationMedia,
} from './conversationMediaMarkup';

export {hasRenderableConversationContent};

export const ConversationMediaRefreshContext = React.createContext<(() => void) | null>(null);

const C = {
  text: '#292724',
  muted: '#79746C',
  mutedSurface: '#F2F0E9',
  primary: '#C96849',
  primarySoft: '#F9E5DB',
  danger: '#B84E52',
  darkMedia: '#302B27',
};
const maxExportBytes = 25 * 1024 * 1024;

type MediaState = {uri: string; mimeType: string};

function formatTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const remainder = safe % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
    : `${minutes}:${String(remainder).padStart(2, '0')}`;
}

function extensionForImage(uri: string, mimeType: string): string {
  if (mimeType === 'image/jpeg') return 'jpg';
  if (mimeType === 'image/webp') return 'webp';
  if (mimeType === 'image/png') return 'png';
  const pathname = uri.split(/[?#]/, 1)[0].toLowerCase();
  const match = /\.(png|jpe?g|webp|gif|bmp|heic)$/.exec(pathname);
  return match?.[1] === 'jpeg' ? 'jpg' : match?.[1] || 'png';
}

function nativePath(uri: string): string {
  const value = uri.replace(/^file:\/\//, '');
  try { return decodeURIComponent(value); } catch { return value; }
}

async function exportImageToPictures(uri: string, mimeType: string): Promise<void> {
  const extension = extensionForImage(uri, mimeType);
  const targetName = `Anywhere-${Date.now()}.${extension}`;
  let temporary = '';
  try {
    let source = '';
    if (uri.startsWith('file://')) {
      source = nativePath(uri);
    } else if (/^https:\/\//i.test(uri)) {
      const directory = `${Dirs.CacheDir}/anywhere-image-export`;
      if (!(await FileSystem.exists(directory))) await FileSystem.mkdir(directory);
      temporary = `${directory}/${Date.now().toString(36)}.${extension}`;
      const result = await FileSystem.fetch(uri, {path: temporary});
      const stat = await FileSystem.stat(temporary).catch(() => null);
      if (!result.ok || result.status >= 400 || !stat || stat.size < 1 || stat.size > maxExportBytes) {
        throw new Error('image_export_download_failed');
      }
      source = temporary;
    } else {
      throw new Error('image_export_source_invalid');
    }
    await FileSystem.cpExternal(source, targetName, 'images');
  } finally {
    if (temporary) await FileSystem.unlink(temporary).catch(() => undefined);
  }
}

const maxPreviewScale = 4;
const doubleTapMs = 280;
const tapSlop = 8;

type Point = {x: number; y: number};
type Size = {width: number; height: number};
type Transform = {scale: number; offset: Point};
type Contact = {key: string; center: Point; distance: number};
const fitTransform: Transform = {scale: 1, offset: {x: 0, y: 0}};
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function readContact(event: GestureResponderEvent): Contact | null {
  // The canvas is the touch target; the transformed image never receives touches.
  const touches = event.nativeEvent.touches;
  if (!touches.length) return null;
  const [first, second] = touches;
  const one = {x: first.locationX, y: first.locationY};
  if (!second) return {key: String(first.identifier), center: one, distance: 0};
  const two = {x: second.locationX, y: second.locationY};
  return {
    key: [first.identifier, second.identifier].sort().join(':'),
    center: {x: (one.x + two.x) / 2, y: (one.y + two.y) / 2},
    distance: Math.hypot(two.x - one.x, two.y - one.y),
  };
}

function ImageGestureCanvas({uri, onError, close}: {uri: string; onError: () => void; close: () => void}) {
  const styles = useThemedStyles(baseStyles);
  const [animated] = useState(() => ({scale: new Animated.Value(1), offset: new Animated.ValueXY()}));
  const transform = useRef(fitTransform);
  const viewport = useRef<Size>({width: 0, height: 0});
  const image = useRef<Size>({width: 0, height: 0});
  const anchor = useRef<{contact: Contact; transform: Transform} | null>(null);
  const tap = useRef<{point: Point; started: number; moved: boolean} | null>(null);
  const previousTap = useRef<{point: Point; ended: number} | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(closeTimer.current), []);

  const apply = (next: Transform) => {
    const {width, height} = viewport.current;
    const imageSize = image.current;
    const fit = imageSize.width > 0 && imageSize.height > 0
      ? Math.min(width / imageSize.width, height / imageSize.height) : 0;
    const maxX = Math.max(0, ((fit ? imageSize.width * fit : width) * next.scale - width) / 2);
    const maxY = Math.max(0, ((fit ? imageSize.height * fit : height) * next.scale - height) / 2);
    const offset = {
      x: maxX ? clamp(next.offset.x, -maxX, maxX) : 0,
      y: maxY ? clamp(next.offset.y, -maxY, maxY) : 0,
    };
    transform.current = {scale: next.scale, offset};
    animated.scale.setValue(next.scale);
    animated.offset.setValue(offset);
  };

  const rebase = (event: GestureResponderEvent) => {
    const contact = readContact(event);
    anchor.current = contact ? {contact, transform: transform.current} : null;
    if (tap.current && event.nativeEvent.touches.length > 1) tap.current.moved = true;
  };
  const start = (event: GestureResponderEvent) => {
    clearTimeout(closeTimer.current);
    const contact = readContact(event);
    tap.current = contact && event.nativeEvent.touches.length === 1
      ? {point: contact.center, started: Date.now(), moved: false} : null;
    rebase(event);
  };
  const move = (event: GestureResponderEvent) => {
    const contact = readContact(event);
    const from = anchor.current;
    if (!contact) return;
    if (tap.current && (event.nativeEvent.touches.length > 1 ||
      Math.hypot(contact.center.x - tap.current.point.x, contact.center.y - tap.current.point.y) > tapSlop)) {
      tap.current.moved = true;
    }
    if (!from || from.contact.key !== contact.key || (contact.distance > 0 && from.contact.distance === 0)) {
      rebase(event);
      return;
    }
    const initial = from.transform;
    const scale = contact.distance && from.contact.distance
      ? clamp(initial.scale * contact.distance / from.contact.distance, 1, maxPreviewScale)
      : initial.scale;
    const ratio = scale / initial.scale;
    const cx = viewport.current.width / 2;
    const cy = viewport.current.height / 2;
    apply({scale, offset: {
      x: contact.center.x - cx - (from.contact.center.x - cx - initial.offset.x) * ratio,
      y: contact.center.y - cy - (from.contact.center.y - cy - initial.offset.y) * ratio,
    }});
  };
  const release = () => {
    const ended = Date.now();
    const candidate = tap.current;
    anchor.current = null;
    tap.current = null;
    const previous = previousTap.current;
    previousTap.current = null;
    if (!candidate || candidate.moved || ended - candidate.started > doubleTapMs) return;
    if (previous && candidate.started - previous.ended <= doubleTapMs &&
      Math.hypot(candidate.point.x - previous.point.x, candidate.point.y - previous.point.y) <= tapSlop * 4) {
      apply(fitTransform);
      return;
    }
    previousTap.current = {point: candidate.point, ended};
    closeTimer.current = setTimeout(close, doubleTapMs);
  };

  return <View
    accessibilityLabel="图片预览画布"
    accessibilityHint="双指缩放，放大后拖动，双击复位，轻点退出"
    accessible
    accessibilityActions={[{name: 'activate', label: '退出图片预览'}]}
    onAccessibilityAction={event => {if (event.nativeEvent.actionName === 'activate') close();}}
    onAccessibilityEscape={close}
    style={styles.imageGestureSurface}
    onLayout={event => {
      const {width, height} = event.nativeEvent.layout;
      if (width === viewport.current.width && height === viewport.current.height) return;
      viewport.current = {width, height};
      anchor.current = null;
      tap.current = null;
      apply(fitTransform);
    }}
    onStartShouldSetResponder={() => true}
    onResponderGrant={start}
    onResponderStart={rebase}
    onResponderMove={move}
    onResponderEnd={rebase}
    onResponderRelease={release}
    onResponderTerminate={() => {anchor.current = null; tap.current = null; previousTap.current = null;}}
  >
    <View pointerEvents="none" style={styles.imageFullscreen}>
      <Animated.Image
        source={{uri}}
        resizeMode="contain"
        style={[styles.imageFullscreen, {transform: [{translateX: animated.offset.x}, {translateY: animated.offset.y}, {scale: animated.scale}]}]}
        onLoad={event => {
          const {width, height} = event.nativeEvent.source;
          image.current = {width, height};
          apply(transform.current);
        }}
        onError={onError}
      />
    </View>
  </View>;
}

type PhotoGestureProps = ViewProps & {imageAspectRatio: number; onPhotoDismiss: () => void};
const NativePhotoGestureView = Platform.OS === 'android'
  ? requireNativeComponent<PhotoGestureProps>('AnywherePhotoGestureView') : null;

function AndroidPhotoCanvas({uri, onError, close}: {uri: string; onError: () => void; close: () => void}) {
  const styles = useThemedStyles(baseStyles);
  const [imageAspectRatio, setImageAspectRatio] = useState(0);
  if (!NativePhotoGestureView) return null;
  return <NativePhotoGestureView
    style={styles.imageGestureSurface}
    accessible
    accessibilityLabel="图片预览画布"
    accessibilityHint="双指缩放，放大后拖动，双击复位，轻点退出"
    onPhotoDismiss={close}
    imageAspectRatio={imageAspectRatio}
  >
    <Image
      source={{uri}}
      resizeMode="contain"
      style={styles.imageFullscreen}
      onLoad={event => {
        const {width, height} = event.nativeEvent.source;
        if (width > 0 && height > 0) setImageAspectRatio(width / height);
      }}
      onError={onError}
    />
  </NativePhotoGestureView>;
}

export function ImagePreview({state, onError}: {state: MediaState; onError: () => void}) {
  const styles = useThemedStyles(baseStyles);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const close = () => setOpen(false);
  const save = () => {
    Alert.alert('保存图片', '将把当前图片保存到系统图片目录。', [
      {text: '取消', style: 'cancel'},
      {
        text: saving ? '正在保存…' : '保存',
        onPress: () => {
          setSaving(true);
          exportImageToPictures(state.uri, state.mimeType)
            .then(() => Alert.alert('已保存', '图片已保存到系统图片目录。'))
            .catch(() => Alert.alert('保存失败', '暂时无法保存图片，请检查网络或存储空间。'))
            .finally(() => setSaving(false));
        },
      },
    ]);
  };
  return <>
    <Pressable
      accessibilityLabel="打开图片预览"
      onPress={() => setOpen(true)}
      onLongPress={save}
      delayLongPress={420}
      style={styles.imagePress}
    >
      <Image accessibilityLabel="聊天图片" source={{uri: state.uri}} resizeMode="contain" style={styles.image} onError={onError} />

    </Pressable>
    {open ? <Modal transparent animationType="fade" onRequestClose={close}>
      <View style={styles.imageModal}>
        {Platform.OS === 'android'
          ? <AndroidPhotoCanvas key={state.uri} uri={state.uri} onError={onError} close={close} />
          : <ImageGestureCanvas key={state.uri} uri={state.uri} onError={onError} close={close} />}
      </View>
    </Modal> : null}
  </>;
}

function AudioPlayer({state, onError}: {state: MediaState; opaque: boolean; onError: () => void}) {

  const ended = useRef(false);
  const playingRef = useRef(false);
  const styles = useThemedStyles(baseStyles);
  const ref = useRef<VideoRef>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const toggle = () => {
    const next = !playingRef.current;
    if (!next) ref.current?.pause();
    else {
      if (ended.current) {ref.current?.seek(0); ended.current = false; setPosition(0);}
      ref.current?.resume();
    }
    playingRef.current = next;
    setPlaying(next);
  };
  const seekRelative = (seconds: number) => {
    const next = Math.max(0, Math.min(duration || Number.MAX_SAFE_INTEGER, position + seconds));
    ref.current?.seek(next);
    ended.current = duration > 0 && next >= duration;
    setPosition(next);
  };
  const progress = duration > 0 ? Math.min(100, (position / duration) * 100) : 0;
  return <View style={styles.audioCard}>
    <Video
      ref={ref}
      source={{uri: state.uri}}
      paused={!playing}
      controls={false}
      playInBackground={false}
      style={styles.audioEngine}
      onLoad={event => setDuration(event.duration || 0)}
      onProgress={event => {if (!ended.current) setPosition(event.currentTime || 0);}}
      onEnd={() => {ended.current = true; playingRef.current = false; setPlaying(false); setPosition(0);}}
      onError={onError}
    />
    <View style={styles.audioHeader}><View><Text style={styles.audioTitle}>音频播放</Text></View><Text style={styles.audioTime}>{formatTime(position)} / {formatTime(duration)}</Text></View>
    <View style={styles.audioProgressTrack}><View style={[styles.audioProgressFill, {width: `${progress}%`}]} /></View>
    <View style={styles.audioControls}>
      <Pressable accessibilityLabel="音频后退十秒" style={styles.skipButton} onPress={() => seekRelative(-10)}><Text style={styles.skipButtonText}>−10</Text></Pressable>
      <Pressable accessibilityLabel={playing ? '暂停音频' : '播放音频'} style={styles.playButton} onPress={toggle}><Text style={styles.playButtonText}>{playing ? 'Ⅱ' : '▶'}</Text></Pressable>
      <Pressable accessibilityLabel="音频前进十秒" style={styles.skipButton} onPress={() => seekRelative(10)}><Text style={styles.skipButtonText}>+10</Text></Pressable>
    </View>
  </View>;
}

function VideoPlayer({state, onError}: {state: MediaState; opaque: boolean; onError: () => void}) {
  const styles = useThemedStyles(baseStyles);
  const ref = useRef<VideoRef>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const toggle = () => {
    setPlaying(current => {
      if (current) ref.current?.pause();
      else ref.current?.resume();
      return !current;
    });
  };
  const progress = duration > 0 ? Math.min(100, (position / duration) * 100) : 0;
  return <View style={styles.videoCard}>
    <Video
      ref={ref}
      source={{uri: state.uri}}
      paused={!playing}
      controls={false}
      resizeMode="contain"
      style={styles.video}
      onLoad={event => setDuration(event.duration || 0)}
      onProgress={event => setPosition(event.currentTime || 0)}
      onEnd={() => { setPlaying(false); setPosition(0); }}
      onError={onError}
    />
    <Pressable accessibilityLabel={playing ? '暂停视频' : '播放视频'} style={styles.videoTapLayer} onPress={toggle}>
      {!playing ? <View style={styles.videoPlayBadge}><Text style={styles.videoPlayText}>▶</Text></View> : null}
    </Pressable>
    <View style={styles.videoFooter}>
      <View style={styles.videoFooterCopy}><View style={styles.videoProgressTrack}><View style={[styles.videoProgressFill, {width: `${progress}%`}]} /></View><Text style={styles.videoTime}>{formatTime(position)} / {formatTime(duration)}</Text></View>
      <Pressable accessibilityLabel="视频全屏播放" style={styles.fullscreenButton} onPress={() => ref.current?.presentFullscreenPlayer()}><Text style={styles.fullscreenButtonText}>全屏</Text></Pressable>
    </View>
  </View>;
}

function MediaPreview({media, desktopId, conversationId, request}: {media: ConversationMedia; desktopId: string; conversationId: string; request: RemoteRequest}) {
  const styles = useThemedStyles(baseStyles);
  const [state, setState] = useState<MediaState | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const refresh = React.useContext(ConversationMediaRefreshContext);
  const refreshRef = useRef(refresh); refreshRef.current = refresh;
  const refreshedUri = useRef('');
  useEffect(() => {
    let active = true;
    setError('');
    setState(null);
    if (!media.opaque) {
      cacheRemoteHttpsResource({url: media.uri, namespace: 'media'})
        .then(value => { if (active) setState(value); })
        .catch(() => { if (active) setError('媒体暂不可用'); });
      return () => { active = false; };
    }
    getConversationMediaCache({desktopId, conversationId, mediaId: media.uri.match(/^anywhere-media:\/\/([A-Za-z0-9_-]{16,160})/)?.[1] || '', request})
      .then(value => { if (active) setState(value); })
      .catch(cause => {
        if (!active) return;
        setError('媒体暂不可用');
        if (refreshedUri.current !== media.uri && (cause as {code?: string})?.code === 'remote_media_not_found') {
          refreshedUri.current = media.uri; refreshRef.current?.();
        }
      });
    return () => { active = false; };
  }, [attempt, conversationId, desktopId, media.opaque, media.uri, request]);
  if (error) return <Pressable accessibilityRole="button" accessibilityLabel="重试加载媒体" style={styles.mediaPlaceholder} onPress={() => {refresh?.(); setAttempt(value => value + 1);}}><Text style={styles.mediaError}>{error}</Text></Pressable>;
  if (!state) return <View style={styles.mediaPlaceholder}><ActivityIndicator accessibilityLabel="正在加载" color={C.primary} /></View>;
  if (media.kind === 'image') return <ImagePreview state={state} onError={() => setError('图片加载失败')} />;
  if (media.kind === 'video') return <VideoPlayer state={state} opaque={media.opaque} onError={() => setError('视频播放失败')} />;
  return <AudioPlayer state={state} opaque={media.opaque} onError={() => setError('音频播放失败')} />;
}

/** Render constrained Markdown/HTML media. Direct media is HTTPS-only; local Desktop media must use opaque IDs. */
export function ConversationMarkdown({value, desktopId, conversationId, request, color}: {value: string; desktopId: string; conversationId: string; request: RemoteRequest; color?: string}) {
  const styles = useThemedStyles(baseStyles);
  const theme = useTheme();
  color = color ? theme.color(color) : theme.colors.text;
  const file = extractedFileNotice(value);
  const blocks = useMemo(() => file ? [] : parseConversationContent(value), [file, value]);
  if (file) return <View style={styles.root}><Text selectable style={{color: color || C.text}}>{file}</Text></View>;
  return <View style={styles.root}>{blocks.map(block => block.kind === 'text'
    ? <NativeMarkdown key={`text-${block.value.slice(0, 32)}-${blocks.indexOf(block)}`} value={block.value} color={color} />
    : <MediaPreview key={block.media.key} media={block.media} desktopId={desktopId} conversationId={conversationId} request={request} />,
  )}</View>;
}

const baseStyles = StyleSheet.create({
  root: {width: '100%', gap: 9, minWidth: 0, maxWidth: '100%', flexGrow: 0, flexShrink: 0},
  mediaPlaceholder: {minHeight: 68, alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: 14, backgroundColor: C.mutedSurface},
  mediaHint: {fontSize: 12, color: C.muted},
  mediaError: {fontSize: 12, color: C.danger},
  imagePress: {position: 'relative'},
  image: {width: '100%', height: 220, borderRadius: 16, backgroundColor: C.mutedSurface},
  imageModal: {flex: 1, backgroundColor: 'rgba(24,22,20,0.96)'},
  imageGestureSurface: {flex: 1, overflow: 'hidden'},
  imageFullscreen: {width: '100%', height: '100%'},
  audioCard: {overflow: 'hidden', gap: 12, padding: 14, borderRadius: 18, borderWidth: 1, borderColor: '#ECDACE', backgroundColor: '#FFF8F1'},
  audioEngine: {width: 1, height: 1, opacity: 0},
  audioHeader: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10},
  audioEyebrow: {fontSize: 11, lineHeight: 15, color: '#9A6A55', fontWeight: '700'},
  audioTitle: {marginTop: 1, fontSize: 16, color: C.text, fontWeight: '800'},
  audioTime: {paddingTop: 6, color: C.muted, fontSize: 12, fontVariant: ['tabular-nums']},
  audioProgressTrack: {height: 5, overflow: 'hidden', borderRadius: 3, backgroundColor: '#F0D8CA'},
  audioProgressFill: {height: '100%', borderRadius: 3, backgroundColor: C.primary},
  audioControls: {flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 22},
  skipButton: {minWidth: 44, paddingHorizontal: 8, paddingVertical: 10, alignItems: 'center'},
  skipButtonText: {color: '#8A5B47', fontSize: 13, fontWeight: '800'},
  playButton: {width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 24, backgroundColor: C.primary},
  playButtonText: {marginLeft: 2, color: '#FFF9F2', fontSize: 20, fontWeight: '900'},
  videoCard: {overflow: 'hidden', borderRadius: 18, borderWidth: 1, borderColor: '#E8DCD1', backgroundColor: C.darkMedia},
  video: {width: '100%', aspectRatio: 16 / 9, backgroundColor: '#201C19'},
  videoTapLayer: {...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center'},
  videoPlayBadge: {width: 54, height: 54, alignItems: 'center', justifyContent: 'center', borderRadius: 27, backgroundColor: 'rgba(255,249,242,0.90)'},
  videoPlayText: {marginLeft: 3, color: C.primary, fontSize: 22, fontWeight: '900'},
  videoFooter: {flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: '#403832'},
  videoFooterCopy: {flex: 1, gap: 5},
  videoEyebrow: {color: '#F3D8C7', fontSize: 11, fontWeight: '700'},
  videoProgressTrack: {height: 4, overflow: 'hidden', borderRadius: 2, backgroundColor: '#6C5C51'},
  videoProgressFill: {height: '100%', backgroundColor: '#E8906D'},
  videoTime: {color: '#E8DDD5', fontSize: 11, fontVariant: ['tabular-nums']},
  fullscreenButton: {borderRadius: 9, paddingHorizontal: 10, paddingVertical: 8, backgroundColor: '#5A4A3F'},
  fullscreenButtonText: {color: '#FFF9F2', fontSize: 12, fontWeight: '800'},
});

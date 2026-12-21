import type {RefObject} from 'react';
import {findNodeHandle, NativeModules, type View} from 'react-native';

// Capture only this mounted message, never the screen or the surrounding process.
// The target must be a non-collapsible native View; controls belong outside it.
export async function copyMessageAsImage(ref: RefObject<View | null>): Promise<void> {
  const tag = ref.current ? findNodeHandle(ref.current) : null;
  if (!tag) throw new Error('这条消息已离开屏幕，请重新选择。');
  const bridge = NativeModules.MessageImage as {copy?: (id: number) => Promise<void>} | undefined;
  if (!bridge?.copy) throw new Error('复制图片需要新版客户端，请重新安装应用。');
  await bridge.copy(tag);
}

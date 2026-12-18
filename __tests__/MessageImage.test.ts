import {copyMessageAsImage} from '../src/native/MessageImage';
import {NativeModules, type View} from 'react-native';
import {findNodeHandle} from 'react-native';

jest.mock('react-native', () => ({NativeModules: {}, findNodeHandle: jest.fn()}));
const find = jest.mocked(findNodeHandle);

describe('single-message image clipboard', () => {
  const bubble = {} as View;
  afterEach(() => {
    find.mockReset();
    delete NativeModules.MessageImage;
  });

  it('captures only the specified mounted bubble tag, not an enclosing group', async () => {
    find.mockReturnValue(47);
    const copy = jest.fn().mockResolvedValue(undefined);
    NativeModules.MessageImage = {copy};
    await copyMessageAsImage({current: bubble});
    expect(find).toHaveBeenCalledWith(bubble);
    expect(copy.mock.calls).toEqual([[47]]);
  });

  it('does not capture a stale or unmounted selection', async () => {
    const copy = jest.fn();
    NativeModules.MessageImage = {copy};
    await expect(copyMessageAsImage({current: null})).rejects.toThrow('离开屏幕');
    find.mockReturnValue(null);
    await expect(copyMessageAsImage({current: bubble})).rejects.toThrow('离开屏幕');
    expect(copy).not.toHaveBeenCalled();
  });

  it('does not silently turn image copy into text when the native build is older', async () => {
    find.mockReturnValue(42);
    await expect(copyMessageAsImage({current: bubble})).rejects.toThrow('新版客户端');
    NativeModules.MessageImage = {copy: jest.fn().mockRejectedValue(new Error('PNG 失败'))};
    await expect(copyMessageAsImage({current: bubble})).rejects.toThrow('PNG 失败');
  });
});

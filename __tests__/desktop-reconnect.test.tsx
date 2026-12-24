import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {AppState, type AppStateStatus} from 'react-native';
import type {RemoteClientStatus} from '../src/remote/client';
import type {PairedDesktop} from '../src/domain/pairing';
import {useDesktops} from '../src/hooks/useDesktops';

import {saveDesktopIndex} from '../src/services/secureStore';

type MockClient = {onStatus: (status: RemoteClientStatus, detail?: string) => void};
const mockClients: MockClient[] = [];
const mockProbe = jest.fn(async () => ({}));

const mockNativeState = jest.fn(async () => ({connected: true, queuedBytes: 0}));
const mockConnectAttempt = jest.fn(async () => undefined);
const mockInitialize = jest.fn(async () => ({}));
let mockAppStateListener: (state: AppStateStatus) => void;
const mockRemoveListener = jest.fn();
const mockDesktop: PairedDesktop = {
  id: 'desktop-reconnect-fixture-0001', name: 'Fixture Desktop',
  endpoint: 'https://192.168.1.88:17860', endpoints: ['https://192.168.1.88:17860'],
  tlsMode: 'pinned', certificateFingerprint: 'AA'.repeat(32),
  desktopIdentityPublicKey: 'fixture', pairedAt: '2026-10-19T00:00:00.000Z',
};
jest.mock('../src/services/secureStore', () => ({
  loadDesktopIndex: jest.fn(async () => [mockDesktop]),
  loadDesktopCredential: jest.fn(async () => ({rootSecret: 'fixture'})),
  loadOrCreateDeviceIdentity: jest.fn(async () => ({deviceId: 'fixture'})),
  saveDesktopIndex: jest.fn(async () => undefined),
  removeDesktopCredential: jest.fn(async () => undefined),
}));
jest.mock('../src/remote/client', () => ({
  RemoteClient: class {
    readonly options: MockClient;
    constructor(mockOptions: MockClient) {
      this.options = mockOptions;
      mockClients.push(mockOptions);
    }
    async connect() {
      this.options.onStatus('connecting');
      this.options.onStatus('handshaking');
      try { await mockConnectAttempt(); } catch (error) {
        this.options.onStatus('closed', 'transport:network_io');
        throw error;
      }
      this.options.onStatus('online');
    }
    async request(method: string) { return method === 'remote.ping' ? mockProbe() : mockInitialize(); }

    async nativeState() { return mockNativeState(); }
    async close() { this.options.onStatus('closed'); }
  },
}));

let latest!: ReturnType<typeof useDesktops>;
function Harness() { latest = useDesktops(); return null; }

describe('Desktop reconnect lifecycle', () => {

  it('a slow profile save preserves a later native close, and serialized metadata patches do not overwrite each other', async () => {
    let root!: TestRenderer.ReactTestRenderer, release!: () => void;
    await act(async () => {root = TestRenderer.create(<Harness />);});
    const save = saveDesktopIndex as jest.Mock;
    save.mockImplementationOnce(() => new Promise<void>(resolve => {release = resolve;}));
    let first!: Promise<void>, second!: Promise<void>;
    await act(async () => {first = latest.updateProfile(mockDesktop.id, {profileName: 'new profile'}); second = latest.rename(mockDesktop.id, 'new name');});
    await act(async () => {mockClients[0].onStatus('closed', 'transport:pong_timeout');});
    expect(latest.desktops[0].status).toBe('离线');
    await act(async () => {release(); await first; await second;});
    expect(latest.desktops[0]).toMatchObject({status: '离线', profileName: 'new profile', name: 'new name'});
    expect(latest.desktops[0].detail).toContain('pong_timeout');
    const persisted = save.mock.calls.at(-1)![0][0];
    expect(persisted).not.toHaveProperty('status'); expect(persisted).not.toHaveProperty('connectionGeneration');
    await act(async () => root.unmount());
  });

  beforeEach(() => {
    jest.useFakeTimers(); mockClients.length = 0;
    mockProbe.mockReset().mockResolvedValue({});

    mockNativeState.mockReset().mockResolvedValue({connected: true, queuedBytes: 0});
    mockConnectAttempt.mockReset().mockResolvedValue(undefined);
    mockInitialize.mockReset().mockResolvedValue({});
    mockRemoveListener.mockClear();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      mockAppStateListener = listener;
      return {remove: mockRemoveListener};
    });
  });
  afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

  it('retains the close diagnostic and increases delay across welcome/close loops', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => { root = TestRenderer.create(<Harness />); });
    expect(mockClients).toHaveLength(1);
    expect(latest.desktops[0].status).toBe('在线');
    await act(async () => {
      mockClients[0].onStatus('closed', 'server_close:1011:response_send_failed');
    });
    expect(latest.desktops[0].detail).toBe('Desktop 关闭连接（1011 / response_send_failed）\n1 秒后重连');
    await act(async () => { jest.advanceTimersByTime(999); });
    expect(mockClients).toHaveLength(1);
    await act(async () => { jest.advanceTimersByTime(1); });
    expect(mockClients).toHaveLength(2);
    await act(async () => {
      mockClients[1].onStatus('closed', 'mobile:remote_frame_out_of_order');
    });
    expect(latest.desktops[0].detail).toBe('Mobile 连接校验失败（remote_frame_out_of_order）\n2 秒后重连');
    await act(async () => { jest.advanceTimersByTime(2000); });
    expect(mockClients).toHaveLength(3);
    await act(async () => {
      mockClients[2].onStatus('closed', 'transport:timeout');
    });
    expect(latest.desktops[0].detail).toBe('网络传输中断（timeout）\n4 秒后重连');
    await act(async () => { root.unmount(); });
  });

  it('keeps two quick recovery attempts silent, then marks failed until the next successful welcome', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {root = TestRenderer.create(<Harness />);});
      mockConnectAttempt.mockRejectedValue(new Error('synthetic transport loss'));
      await act(async () => {mockClients[0].onStatus('closed', 'transport:network_io');});
      expect(latest.desktops[0].reconnectFailed).toBe(false);
      await act(async () => {jest.advanceTimersByTime(1000);});
      expect(latest.desktops[0].reconnectFailed).toBe(false);
      await act(async () => {jest.advanceTimersByTime(2000);});
      expect(latest.desktops[0].reconnectFailed).toBe(true);
      mockConnectAttempt.mockResolvedValue(undefined);
      await act(async () => {jest.advanceTimersByTime(4000);});
      expect(latest.desktops[0]).toMatchObject({status: '在线', reconnectFailed: false});
    } finally {if (root) await act(async () => root.unmount());}
  });

  it('pauses background retry and immediately restores a disconnected foreground session', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => { root = TestRenderer.create(<Harness />); });
    await act(async () => {
      mockAppStateListener('background');
      mockClients[0].onStatus('closed', 'transport:network_io');
      jest.advanceTimersByTime(60_000);
    });
    expect(mockClients).toHaveLength(1);
    expect(latest.desktops[0].detail).toBe('回到前台后恢复连接。');
    await act(async () => { mockAppStateListener('active'); });
    expect(mockClients).toHaveLength(2);
    expect(latest.desktops[0].status).toBe('在线');
    await act(async () => root.unmount());
    expect(mockRemoveListener).toHaveBeenCalled();
  });

  it('probes and reuses a healthy native socket on resume rather than closing it', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => { root = TestRenderer.create(<Harness />); });
    await act(async () => { mockAppStateListener('background'); });
    await act(async () => { mockAppStateListener('active'); });
    expect(mockProbe).toHaveBeenCalledTimes(1);
    expect(mockClients).toHaveLength(1);
    expect(latest.desktops[0].status).toBe('在线');
    await act(async () => root.unmount());
  });

  it.each(['initial', 'retry'] as const)('foreground return preserves the %s in-flight handshake and its deadline owner', async phase => {
    let root!: TestRenderer.ReactTestRenderer;
    let finish!: () => void;
    const hold = () => new Promise<undefined>(resolve => {finish = () => resolve(undefined);});
    if (phase === 'initial') mockConnectAttempt.mockImplementationOnce(hold);
    await act(async () => {root = TestRenderer.create(<Harness />);});
    if (phase === 'retry') {
      mockConnectAttempt.mockImplementationOnce(hold);
      await act(async () => {mockClients[0].onStatus('closed', 'transport:network_io');jest.advanceTimersByTime(1000);});
    }
    const count = mockClients.length;
    expect(latest.desktops[0].status).toBe('连接中');
    await act(async () => {mockAppStateListener('background');mockAppStateListener('active');});
    expect(mockClients).toHaveLength(count);expect(mockNativeState).not.toHaveBeenCalled();expect(mockProbe).not.toHaveBeenCalled();
    await act(async () => {finish();});
    expect(latest.desktops[0].status).toBe('在线');expect(mockClients).toHaveLength(count);
    await act(async () => root.unmount());
  });


  it('keeps the healthy socket online while the foreground probe is pending, including photo-picker return', async () => {
    let finish!: (value: {}) => void;
    mockProbe.mockImplementationOnce(() => new Promise<{}>(resolve => {finish = resolve;}));
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => {root = TestRenderer.create(<Harness />);});
    await act(async () => {mockAppStateListener('background'); mockAppStateListener('active');});
    expect(latest.desktops[0].status).toBe('在线'); expect(mockClients).toHaveLength(1);
    await act(async () => finish({}));
    expect(latest.desktops[0].status).toBe('在线');
    await act(async () => root.unmount());
  });

  it('does not kill a working socket when a foreground application ping times out behind transfers', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => {root = TestRenderer.create(<Harness />);});
    mockProbe.mockRejectedValueOnce(Object.assign(new Error('queued ping'), {code: 'remote_request_timeout'}));
    await act(async () => {mockAppStateListener('background'); mockAppStateListener('active');});
    expect(mockClients).toHaveLength(1); expect(latest.desktops[0].status).toBe('在线');
    await act(async () => root.unmount());
  });


  it('reconnects only after three consecutive foreground ping timeouts on the same client', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => {root = TestRenderer.create(<Harness />);});
    const tick = async () => {await act(async () => {jest.advanceTimersByTime(20_000);});};
    const timeout = Object.assign(new Error('timeout'), {code: 'remote_request_timeout'});
    mockProbe.mockRejectedValueOnce(timeout).mockRejectedValueOnce(timeout);
    await tick(); await tick();
    expect(mockClients).toHaveLength(1);
    await tick(); // Successful response resets the streak.
    mockProbe.mockRejectedValue(timeout);
    await tick(); await tick();
    expect(mockClients).toHaveLength(1);
    await tick();
    expect(mockClients).toHaveLength(2);
    expect(latest.desktops[0].status).toBe('在线');
    await tick();
    expect(mockClients).toHaveLength(2);
    await act(async () => root.unmount());
  });

  it('ignores a third timeout from a replaced connection and does not overlap probes', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => {root = TestRenderer.create(<Harness />);});
    const tick = async () => {await act(async () => {jest.advanceTimersByTime(20_000);});};
    const timeout = Object.assign(new Error('timeout'), {code: 'remote_request_timeout'});
    let reject!: (cause: Error) => void;
    mockProbe.mockRejectedValueOnce(timeout).mockRejectedValueOnce(timeout)
      .mockImplementationOnce(() => new Promise<{}>((_, fail) => {reject = fail;}));
    await tick(); await tick(); await tick(); await tick();
    expect(mockProbe).toHaveBeenCalledTimes(3);
    await act(async () => {await latest.reconnect(mockDesktop.id);});
    await act(async () => {reject(timeout);});
    expect(mockClients).toHaveLength(2);
    expect(latest.desktops[0].status).toBe('在线');
    await act(async () => root.unmount());
  });

  it('rechecks upload pressure before reconnecting and ignores background timeouts', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => {root = TestRenderer.create(<Harness />);});
    const tick = async () => {await act(async () => {jest.advanceTimersByTime(20_000);});};
    mockProbe.mockRejectedValue({code:'remote_request_timeout'});
    await act(async () => {mockAppStateListener('background'); mockAppStateListener('active');});
    await tick();
    mockNativeState.mockResolvedValueOnce({connected:true, queuedBytes:0}).mockResolvedValue({connected:true, queuedBytes:500});
    await tick(); await tick();
    expect(mockProbe).toHaveBeenCalledTimes(3);
    expect(mockClients).toHaveLength(1);
    mockNativeState.mockResolvedValue({connected:true, queuedBytes:0});
    await tick(); await tick();
    await act(async () => {mockAppStateListener('background');});
    await tick();
    await act(async () => {mockAppStateListener('active');});
    expect(mockClients).toHaveLength(1);
    await act(async () => root.unmount());
  });

  it('replaces a stale foreground socket once and preserves subsequent failure diagnostics', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => { root = TestRenderer.create(<Harness />); });
    mockProbe.mockRejectedValueOnce(new Error('synthetic stale socket'));
    await act(async () => { mockAppStateListener('background'); });
    await act(async () => { mockAppStateListener('active'); });
    expect(mockClients).toHaveLength(2);
    await act(async () => { mockClients[1].onStatus('closed', 'transport:network_io'); });
    expect(latest.desktops[0].detail).toContain('network_io');
    await act(async () => root.unmount());
  });


  it('manual reconnect bypasses retry delay and ignores old-generation callbacks', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => { root = TestRenderer.create(<Harness />); });
    const old = mockClients[0];
    await act(async () => { old.onStatus('closed', 'transport:network_io'); });
    await act(async () => { await latest.reconnect(mockDesktop.id); });
    expect(mockClients).toHaveLength(2);
    await act(async () => { old.onStatus('closed', 'transport:timeout'); old.onStatus('online'); });
    expect(latest.desktops[0].status).toBe('在线');
    expect(latest.desktops[0].detail).toBeUndefined();
    await act(async () => { jest.advanceTimersByTime(1000); });
    expect(mockClients).toHaveLength(2);
    await act(async () => root.unmount());
  });

  it('continues retrying after many transient drops rather than exhausting a retry budget', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => { root = TestRenderer.create(<Harness />); });
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await act(async () => { mockClients.at(-1)!.onStatus('closed', 'transport:network_io'); });
      await act(async () => { jest.advanceTimersByTime(Math.min(1000 * 2 ** attempt, 30000)); });
      expect(mockClients).toHaveLength(attempt + 2);
    }
    expect(latest.desktops[0].status).toBe('在线');
    await act(async () => root.unmount());
  });


  it('recovers after eight initial connection failures without restarting the app', async () => {
    for (let attempt = 0; attempt < 8; attempt += 1) mockConnectAttempt.mockRejectedValueOnce(new Error('synthetic no signal'));
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => { root = TestRenderer.create(<Harness />); });
    for (let attempt = 0; attempt < 8; attempt += 1) {
      expect(latest.desktops[0].status).toBe('离线');
      await act(async () => { jest.advanceTimersByTime(Math.min(1000 * 2 ** attempt, 30000)); });
    }
    expect(mockClients).toHaveLength(9);
    expect(latest.desktops[0].status).toBe('在线');
    await act(async () => root.unmount());
  });

  it('replaces a native-closed socket without waiting for the application ping timeout', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => {root = TestRenderer.create(<Harness />);});
    mockNativeState.mockResolvedValueOnce({connected: false, queuedBytes: 0});
    await act(async () => {mockAppStateListener('background'); mockAppStateListener('active');});
    expect(mockProbe).not.toHaveBeenCalled();
    expect(mockClients).toHaveLength(2);
    await act(async () => root.unmount());
  });
  it('does not enqueue a foreground probe behind native upload bytes', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => {root = TestRenderer.create(<Harness />);});
    mockNativeState.mockResolvedValueOnce({connected: true, queuedBytes: 524288});
    await act(async () => {mockAppStateListener('background'); mockAppStateListener('active');});
    expect(mockProbe).not.toHaveBeenCalled();
    expect(mockClients).toHaveLength(1);
    await act(async () => root.unmount());
  });


  it('manual reconnect does not await a stalled initialization from the old connection', async () => {
    let release!: (value: {}) => void;
    mockInitialize.mockImplementationOnce(() => new Promise<{}>(resolve => { release = resolve; }));
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => { root = TestRenderer.create(<Harness />); });
    await act(async () => { await latest.reconnect(mockDesktop.id); });
    expect(mockClients).toHaveLength(2);
    expect(latest.desktops[0].status).toBe('在线');
    await act(async () => { release({}); });
    expect(latest.desktops[0].status).toBe('在线');
    await act(async () => root.unmount());
  });


  it('resets delay only after the socket stayed online for 30 seconds', async () => {
    let root!: TestRenderer.ReactTestRenderer;
    await act(async () => { root = TestRenderer.create(<Harness />); });
    await act(async () => { mockClients[0].onStatus('closed', 'transport:network_io'); });
    await act(async () => { jest.advanceTimersByTime(1000); });
    await act(async () => { jest.advanceTimersByTime(31_000); });
    await act(async () => { mockClients[1].onStatus('closed', 'transport:network_io'); });
    expect(latest.desktops[0].detail).toContain('1 秒后重连');
    await act(async () => { root.unmount(); });
  });
});

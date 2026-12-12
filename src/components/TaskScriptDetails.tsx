import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import {
  checkTime,
  formatRun,
  requestTitle,
  runError,
  runOutput,
  runTitle,
  taskError,
  type ScriptLog,
  type ScriptRun,
} from '../domain/taskScript';
import type { RemoteRequest } from '../remote/api';
import { NativeMarkdown } from './NativeMarkdown';
import { ActivityIndicator } from './ThemedNative';
import { palettes, useThemedStyles } from './theme';

export type ScriptPanel =
  | { kind: 'guide' }
  | { kind: 'log'; id: string; checkId?: string };
type Props = {
  panel: ScriptPanel;
  desktopId: string;
  taskName: string;
  request: RemoteRequest;
  onClose: () => void;
};

function CheckDetails({ run }: { run: ScriptRun }) {
  const s = useThemedStyles(styles);
  const error = runError(run);
  const output = runOutput(run);
  const info = run.details;
  return (
    <View style={s.group}>
      <Text style={s.heading}>{runTitle(run)}</Text>
      {error ? (
        <Text selectable style={s.error}>
          {error}
        </Text>
      ) : null}
      {info ? (
        <>
          <Text style={s.meta}>
            请求明细 · {info.requests.length} 次　总耗时 {info.durationMs} ms
          </Text>
          {info.requests.map((item, index) => (
            <View style={s.card} key={index}>
              <Text selectable style={[s.code, item.error ? s.error : s.good]}>
                {requestTitle(item)}
              </Text>
              <Text selectable style={s.code}>
                {item.address}
              </Text>
              {item.tool ? (
                <Text selectable style={s.meta}>
                  工具 · {item.tool}
                </Text>
              ) : null}
              {item.error ? (
                <Text selectable style={s.error}>
                  {item.error}
                </Text>
              ) : null}
            </View>
          ))}
        </>
      ) : (
        <Text style={s.meta}>此记录仅有执行摘要。</Text>
      )}
      {output ? (
        <View style={s.card}>
          <Text style={s.meta}>脚本输出</Text>
          <Text style={s.code} selectable>
            {output}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

export function TaskScriptDetails({
  panel,
  desktopId,
  request,
  onClose,
  taskName,
}: Props) {
  const s = useThemedStyles(styles);
  const [log, setLog] = useState<ScriptLog | null>(null);
  const [guide, setGuide] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [history, setHistory] = useState(false);
  const [ai, setAi] = useState(false);
  const generation = useRef<symbol | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const load = useCallback(
    async (checkId?: string) => {
      const token = Symbol('read');
      generation.current = token;
      setLoading(true);
      setError('');
      setFeedback('');
      try {
        if (panel.kind === 'guide') {
          const result = await request<{ markdown: string }>(
            desktopId,
            'management.catalog',
            { section: 'tasks', view: 'scriptGuide' },
          );
          if (generation.current === token) setGuide(result.markdown);
        } else {
          const result = await request<ScriptLog>(
            desktopId,
            'management.catalog',
            {
              section: 'tasks',
              view: 'scriptLog',
              id: panel.id,
              ...(checkId ? { checkId } : {}),
            },
          );
          if (generation.current !== token) return;
          setLog(result);
          setHistory(false);
        }
      } catch (cause) {
        if (generation.current === token)
          setError(taskError(cause, '读取失败，请重试。'));
      } finally {
        if (generation.current === token) setLoading(false);
      }
    },
    [panel, desktopId, request],
  );
  useEffect(() => {
    setLog(null);
    setGuide('');
    load(panel.kind === 'log' ? panel.checkId : undefined);
    return () => {
      generation.current = null;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [load, panel]);
  const run = log?.selected;
  const isGuide = panel.kind === 'guide';
  const latest = run?.id === log?.checks[0]?.id;
  function copy() {
    const text = isGuide ? guide : run ? formatRun(taskName, run) : '';
    if (!text) return;
    try {
      Clipboard.setString(text);
      setFeedback('已复制');
    } catch {
      setFeedback('复制失败');
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setFeedback(''), 1500);
  }
  const title = isGuide
    ? '脚本规范与示例'
    : history
    ? '最近执行记录'
    : '运行日志';
  const back = () => (history ? setHistory(false) : onClose());
  return (
    <Modal visible transparent animationType="fade" onRequestClose={back}>
      <View style={s.overlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={back}
          accessibilityLabel="关闭详情"
        />
        <View style={s.dialog}>
          <View style={s.header}>
            <Text style={s.title}>{title}</Text>
            {!history && (guide || run) ? (
              <Pressable
                hitSlop={6}
                accessibilityRole="button"
                disabled={loading}
                onPress={copy}
              >
                <Text style={s.link}>
                  {feedback || (isGuide ? '复制全文' : '复制本次日志')}
                </Text>
              </Pressable>
            ) : null}
            <Pressable hitSlop={5} accessibilityRole="button" onPress={back}>
              <Text style={s.link}>{history ? '返回' : '关闭'}</Text>
            </Pressable>
          </View>
          {!isGuide && log ? (
            <View style={s.tools}>
              {history ? (
                <>
                  <Pressable onPress={() => setAi(false)}>
                    <Text style={ai ? s.meta : s.link}>脚本检查</Text>
                  </Pressable>
                  <Pressable onPress={() => setAi(true)}>
                    <Text style={ai ? s.link : s.meta}>AI 执行</Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Pressable
                    onPress={() => {
                      setHistory(true);
                      setAi(false);
                    }}
                  >
                    <Text style={s.link}>最近执行记录</Text>
                  </Pressable>
                  <Pressable disabled={loading} onPress={() => load()}>
                    <Text style={s.link}>刷新最新</Text>
                  </Pressable>
                </>
              )}
            </View>
          ) : null}
          {error ? (
            <View style={s.tools}>
              <Text style={s.error}>{error}</Text>
              <Pressable onPress={() => load()}>
                <Text style={s.link}>重试</Text>
              </Pressable>
            </View>
          ) : null}
          {loading ? <ActivityIndicator style={s.loading} /> : null}
          <ScrollView
            key={history ? 'history' : run?.id || 'current'}
            style={s.scroll}
            contentContainerStyle={s.content}
            keyboardShouldPersistTaps="handled"
          >
            {guide ? <NativeMarkdown value={guide} /> : null}
            {log && history && !ai
              ? log.checks.map(item => (
                  <Pressable
                    key={item.id}
                    disabled={loading}
                    onPress={() => load(item.id)}
                    accessibilityRole="button"
                    style={s.card}
                  >
                    <Text
                      style={[s.heading, item.outcome === 'failed' && s.error]}
                    >
                      {runTitle(item)}
                    </Text>
                    {item.message ? (
                      <Text numberOfLines={2} style={s.meta}>
                        {item.message}
                      </Text>
                    ) : null}
                  </Pressable>
                ))
              : null}
            {log && history && ai
              ? log.aiHistory.map((item, i) => (
                  <View style={s.card} key={i}>
                    <Text style={item.status === 'success' ? s.good : s.error}>
                      {checkTime(item.time)} ·{' '}
                      {item.status === 'success' ? '成功' : '失败 / 中断'}
                    </Text>
                  </View>
                ))
              : null}
            {log && !history && run ? <CheckDetails run={run} /> : null}
            {log &&
            !history &&
            latest &&
            log.summary.cooldownUntil &&
            log.summary.nextCheckAt ? (
              <Text style={s.meta}>
                暂停检查至 {checkTime(log.summary.cooldownUntil)}
              </Text>
            ) : null}
            {log &&
            !history &&
            latest &&
            log.lastError &&
            log.lastErrorId !== run?.id ? (
              <View style={s.card}>
                <Text style={s.meta}>
                  最近一次报错{' '}
                  {log.lastErrorAt ? checkTime(log.lastErrorAt) : ''}
                </Text>
                <Text selectable style={s.error}>
                  {log.lastError}
                </Text>
                {log.lastErrorId &&
                log.checks.some(check => check.id === log.lastErrorId) ? (
                  <Pressable onPress={() => load(log.lastErrorId ?? undefined)}>
                    <Text style={s.link}>查看该次检查</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            {log &&
            (history ? !(ai ? log.aiHistory : log.checks).length : !run) ? (
              <Text style={s.meta}>
                {log.summary.running ? '检查中…' : '暂无运行记录'}
              </Text>
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const c = palettes.light;
const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 14,
    backgroundColor: 'rgba(27,24,21,0.45)',
  },
  dialog: {
    width: '100%',
    maxWidth: 720,
    maxHeight: '88%',
    minHeight: 160,
    borderRadius: 22,
    overflow: 'hidden',
    backgroundColor: c.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 16,
    borderBottomColor: c.line,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { flex: 1, color: c.text, fontWeight: '600', fontSize: 17 },
  link: { color: '#C96849', fontSize: 14, fontWeight: '600' },
  tools: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 12,
    paddingHorizontal: 16,
  },
  loading: { padding: 12 },
  scroll: { flexShrink: 1 },
  content: { padding: 16, gap: 12 },
  group: { gap: 10 },
  card: { backgroundColor: c.surface, borderRadius: 14, padding: 12, gap: 6 },
  error: { fontSize: 14, color: '#B84E52', lineHeight: 21 },
  good: { color: '#478561' },
  meta: { color: '#79746C', fontSize: 13, lineHeight: 20 },
  heading: { color: c.text, fontWeight: '600', fontSize: 14, lineHeight: 22 },
  code: {
    color: c.text,
    fontSize: 13,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    lineHeight: 20,
  },
});

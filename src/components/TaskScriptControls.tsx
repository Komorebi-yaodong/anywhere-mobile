import React, { useRef } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { TextInput } from './ThemedNative';
import { palettes, useThemedStyles } from './theme';

type Props = {
  draft: Record<string, unknown>;
  busy: boolean;
  saved: boolean;
  onUpdate: (patch: Record<string, unknown>) => void;
  onGuide: () => void;
  onLog: () => void;
};

export function TaskScriptControls({
  draft,
  busy,
  saved,
  onUpdate,
  onGuide,
  onLog,
}: Props) {
  const s = useThemedStyles(styles);
  const cron = String(draft.scriptCron ?? '');
  const lastCron = useRef('*/5 * * * *');
  const usingCron = draft.cronMode === true || cron !== '';
  function switchMode(next: boolean) {
    if (usingCron === next) return;
    if (cron.trim()) lastCron.current = cron;
    onUpdate({ cronMode: next, scriptCron: next ? lastCron.current : '' });
  }
  return (
    <View style={s.root}>
      <View style={s.mode}>
        {['固定间隔', 'Cron'].map((label, index) => {
          const selected = (index === 1) === usingCron;
          return (
            <Pressable
              key={label}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              disabled={busy}
              style={[s.choice, selected && s.selected]}
              onPress={() => switchMode(index === 1)}
            >
              <Text style={selected ? s.accent : s.muted}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
      <View style={s.row}>
        <View style={s.column}>
          <Text style={s.label}>
            {usingCron ? 'Cron 表达式' : '检查周期（秒）'}
          </Text>
          {usingCron ? (
            <TextInput
              accessibilityLabel="Cron 表达式"
              editable={!busy}
              style={s.input}
              value={cron}
              placeholder="*/5 * * * *"
              autoCorrect={false}
              autoCapitalize="none"
              onChangeText={scriptCron =>
                onUpdate({ scriptCron, cronMode: true })
              }
            />
          ) : (
            <TextInput
              accessibilityLabel="检查周期（秒）"
              editable={!busy}
              style={s.input}
              value={String(draft.scriptIntervalSeconds ?? 30)}
              onChangeText={scriptIntervalSeconds =>
                onUpdate({ scriptIntervalSeconds })
              }
              keyboardType="number-pad"
            />
          )}
        </View>
        <View style={s.column}>
          <Text style={s.label}>触发后暂停（秒）</Text>
          <TextInput
            accessibilityLabel="触发后暂停检查（秒）"
            editable={!busy}
            style={s.input}
            value={String(draft.scriptCooldownSeconds ?? 0)}
            onChangeText={scriptCooldownSeconds =>
              onUpdate({ scriptCooldownSeconds })
            }
            keyboardType="number-pad"
          />
        </View>
      </View>
      {usingCron ? (
        <View style={s.presets}>
          {['*/5 * * * *', '0 9 * * 1-5', '0 9,18 * * *'].map(value => (
            <Pressable
              key={value}
              style={s.preset}
              disabled={busy}
              onPress={() => onUpdate({ scriptCron: value })}
            >
              <Text style={s.presetText}>{value}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View style={s.editor}>
        <View style={s.editorHeader}>
          <Text style={s.label}>JavaScript</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="脚本规范与示例"
            onPress={onGuide}
            style={s.question}
            hitSlop={6}
          >
            <Text style={s.accent}>?</Text>
          </Pressable>
          {saved ? (
            <Pressable
              accessibilityRole="button"
              onPress={onLog}
              style={s.log}
              hitSlop={6}
            >
              <Text style={s.accent}>运行日志</Text>
            </Pressable>
          ) : null}
        </View>
        <TextInput
          accessibilityLabel="JavaScript 脚本"
          value={String(draft.script ?? '')}
          onChangeText={script => onUpdate({ script })}
          editable={!busy}
          multiline
          autoCorrect={false}
          autoCapitalize="none"
          spellCheck={false}
          textAlignVertical="top"
          style={s.code}
        />
      </View>
    </View>
  );
}

const c = palettes.light;
const styles = StyleSheet.create({
  root: { gap: 12 },
  mode: {
    flexDirection: 'row',
    backgroundColor: c.surfaceMuted,
    padding: 4,
    borderRadius: 14,
  },
  choice: {
    flex: 1,
    minHeight: 36,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 11,
  },
  selected: { backgroundColor: c.surface },
  row: { flexDirection: 'row', gap: 10 },
  column: { flex: 1, minWidth: 0, gap: 7 },
  label: { fontSize: 14, fontWeight: '600', color: c.text },
  accent: { color: '#C96849', fontWeight: '600' },
  muted: { color: '#79746C' },
  input: {
    backgroundColor: c.surface,
    borderColor: c.line,
    borderWidth: 1,
    borderRadius: 13,
    minHeight: 46,
    paddingHorizontal: 12,
    color: c.text,
  },
  presets: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  preset: {
    backgroundColor: c.surfaceMuted,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
  },
  presetText: { fontSize: 12, color: c.text },
  editor: {
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: c.surface,
  },
  editorHeader: {
    paddingHorizontal: 13,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.line,
  },
  question: {
    width: 23,
    height: 23,
    borderRadius: 12,
    backgroundColor: c.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  log: { marginLeft: 'auto', paddingVertical: 8 },
  code: {
    height: 208,
    fontSize: 13,
    lineHeight: 20,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    padding: 12,
    color: c.text,
  },
});

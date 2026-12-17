import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { ScrollView, StyleSheet, Text, TextInput } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import { TaskSettings } from '../src/components/TaskSettings';
import { runTitle, type ScriptRun } from '../src/domain/taskScript';
import type { RemoteRequest } from '../src/remote/api';
import { peekSettings } from '../src/services/settingsCache';

const example = `async function main(ctx){return {trigger:ctx.firstRun,data:{text:'Hello'}}}`;
const schema = [
  { key: 'name', type: 'text' },
  { key: 'description', type: 'multiline' },
  { key: 'enabled', type: 'boolean' },
  { key: 'triggerType', type: 'select', options: ['daily', 'script'] },
  { key: 'dailyTime', type: 'time' },
  { key: 'script', type: 'code', example, instruction: '{{script.text}}' },
  { key: 'scriptIntervalSeconds', type: 'number' },
  { key: 'scriptCron', type: 'text' },
  { key: 'scriptCooldownSeconds', type: 'number' },
  { key: 'promptKey', type: 'assistant' },
  { key: 'conversationId', type: 'conversation' },
];
const failed: ScriptRun = {
  id: 'manual-1',
  time: 1234567,
  manual: true,
  outcome: 'failed',
  message: 'missing_template_variable: script.message',
  details: {
    stage: 'prompt',
    durationMs: 35,
    requests: [
      {
        time: 1234567,
        status: 200,
        statusText: 'OK',
        durationMs: 18,
        method: 'POST',
        address: 'https://fixture.invalid/items',
        tool: 'list_items',
      },
    ],
    logs: ['checked'],
    output: { trigger: true, message: 'done', fields: ['text'] },
  },
};
const latest: ScriptRun = {
  id: 'auto-2',
  time: 1234999,
  manual: false,
  outcome: 'unchanged',
  message: 'no updates',
};
const guide = '# 脚本规范\n\n```js\n' + example + '\n```';
function fixture(legacy = false) {
  const fields = legacy
    ? schema
        .slice(0, 5)
        .map(field => ({
          ...field,
          options: field.key === 'triggerType' ? ['daily'] : undefined,
        }))
    : schema;
  const existing = {
    name: 'Existing',
    triggerType: 'script',
    enabled: false,
    scriptCron: '0 9 * * 1-5',
    scriptCooldownSeconds: 90,
    description: '{{script.message}}',
  };
  const catalog = {
    ok: true,
    section: 'tasks',
    options: {},
    schema: fields,
    items: [{ id: 'demo', name: 'Existing', revision: 'v1', enabled: false }],
  };
  const mutations: Record<string, unknown>[] = [];
  const api = jest.fn(
    async (
      _desktop: string,
      method: string,
      p: Record<string, unknown> = {},
    ) => {
      if (method === 'workspace.settings.revision.get')
        return { revision: 'manifest' };
      if (method === 'management.catalog') {
        if (p.view === 'scriptGuide') return { markdown: guide };
        if (p.view === 'scriptSource')
          return { revision: 'v1', script: example };
        if (p.view === 'scriptLog')
          return {
            selected: p.checkId === failed.id ? failed : latest,
            checks: [latest, failed],
            lastError: failed.message,
            lastErrorId: failed.id,
            lastErrorAt: failed.time,
            summary: { running: false },
            aiHistory: [{ time: 123456, status: 'success' }],
          };
        return p.id
          ? { ...catalog, id: p.id, revision: 'v1', value: existing }
          : catalog;
      }
      if (method !== 'management.mutate')
        throw Error('unexpected method: ' + method);
      mutations.push(p);
      if (p.operation === 'runScript')
        return { ok: true, checkId: failed.id, failed: true };
      const value = { ...(p.patch as Record<string, unknown>) };
      delete value.script;
      return {
        ok: true,
        detail: { id: p.id, revision: 'v2', schema: fields, value },
        item: { name: value.name, id: p.id, revision: 'v2', enabled: false },
      };
    },
  );
  return { api, mutations };
}

async function mount(legacy = false) {
  const f = fixture(legacy);
  const request = f.api as RemoteRequest;
  let root!: TestRenderer.ReactTestRenderer;
  const view = (id: string) => (
    <TaskSettings
      desktopId={id}
      request={request}
      onChanged={jest.fn()}
      refreshSignal={0}
    />
  );
  await act(async () => {
    root = TestRenderer.create(view('fixture'));
  });
  const byText = (label: string) =>
    root.root.findAllByType(Text).filter(n => n.props.children === label);
  function button(label: string) {
    let target = byText(label).at(-1)?.parent;
    while (target && !target.props.onPress) target = target.parent;
    if (!target) throw Error('Missing ' + label);
    return target;
  }
  const input = (label: string) =>
    root.root
      .findAllByType(TextInput)
      .find(n => n.props.accessibilityLabel === label)!;
  const press = async (label: string) => {
    await act(async () => {
      await button(label).props.onPress();
    });
  };
  const change = async (label: string, value: string) => {
    await act(async () => {
      input(label).props.onChangeText(value);
    });
  };
  const unmount = async () => {
    await act(async () => root.unmount());
  };
  return {
    ...f,
    root,
    request,
    view,
    button,
    byText,
    press,
    change,
    input,
    unmount,
  };
}

it('creates a paused script using Desktop defaults and runs exactly the saved revision, even on fast double tap', async () => {
  const f = await mount();
  try {
    await f.press('新建定时任务');
    await f.change('任务名称', 'Review');
    await f.press('频率');
    await f.press('脚本触发');
    await f.press('确定');
    expect(f.input('JavaScript 脚本').props.value).toBe(example);
    expect(f.input('任务内容').props.value).toBe('{{script.text}}');
    const source = example + '\n// custom fixture source';
    await f.change('JavaScript 脚本', source);
    await f.change('检查周期（秒）', '45');
    await f.change('触发后暂停检查（秒）', '120');
    const run = f.button('立即运行').props.onPress;
    await act(async () => {
      await Promise.all([run(), run()]);
    });
    expect(f.mutations).toHaveLength(2);
    expect(f.mutations[0]).toMatchObject({
      operation: 'create',
      id: 'Review',
      patch: {
        script: source,
        triggerType: 'script',
        scriptCron: '',
        scriptIntervalSeconds: 45,
        scriptCooldownSeconds: 120,
        enabled: false,
      },
    });
    expect(f.mutations[0].patch).not.toHaveProperty('dailyTime');
    expect(f.mutations[1]).toEqual({
      section: 'tasks',
      operation: 'runScript',
      id: 'Review',
      expectedRevision: 'v2',
    });
    expect(f.api).toHaveBeenCalledWith('fixture', 'management.catalog', {
      section: 'tasks',
      id: 'Review',
      view: 'scriptLog',
      checkId: failed.id,
    });
    await f.press('复制本次日志');
    const text = (Clipboard.setString as jest.Mock).mock.calls.at(-1)?.[0];
    for (const token of [
      '{{script.message}}',
      'data.text',
      'list_items',
      '200 OK',
      '18 ms',
      'POST',
      'checked',
    ])
      expect(text).toContain(token);
    expect(
      JSON.stringify(
        peekSettings(f.request, 'fixture', 'management.catalog', {
          section: 'tasks',
          id: 'Review',
        }),
      ),
    ).not.toContain('custom fixture source');
  } finally {
    await f.unmount();
  }
});

it('reads source on demand, switches checks, copies the guide and edits cron without a calendar patch', async () => {
  const f = await mount();
  try {
    await f.press('Existing');
    expect(f.api).toHaveBeenCalledWith('fixture', 'management.catalog', {
      section: 'tasks',
      view: 'scriptSource',
      id: 'demo',
      expectedRevision: 'v1',
    });
    expect(f.input('Cron 表达式').props.value).toBe('0 9 * * 1-5');
    await f.press('?');
    await f.press('复制全文');
    expect(Clipboard.setString).toHaveBeenLastCalledWith(guide);
    await f.press('关闭');
    await f.press('运行日志');
    await f.press('最近执行记录');
    await f.press('AI 执行');
    await f.press('脚本检查');
    await f.press(runTitle(failed));
    expect(f.api).toHaveBeenCalledWith('fixture', 'management.catalog', {
      section: 'tasks',
      id: 'demo',
      view: 'scriptLog',
      checkId: failed.id,
    });
    await f.press('关闭');
    await f.press('固定间隔');
    await f.press('Cron');
    expect(f.input('Cron 表达式').props.value).toBe('0 9 * * 1-5');
    await f.change('Cron 表达式', '*/10 * * * *');
    await f.change('JavaScript 脚本', example + '\n// edited');
    await f.press('保存任务');
    expect(f.mutations[0]).toMatchObject({
      operation: 'patch',
      expectedRevision: 'v1',
      patch: {
        scriptCron: '*/10 * * * *',
        scriptCooldownSeconds: 90,
        description: '{{script.message}}',
        script: example + '\n// edited',
      },
    });
    expect(f.mutations[0].patch).not.toHaveProperty('scriptIntervalSeconds');
    expect(f.mutations[0].patch).not.toHaveProperty('cronMode');
  } finally {
    await f.unmount();
  }
});

it('does not downgrade an existing script or send unknown operations to an older Desktop', async () => {
  const f = await mount(true);
  try {
    await f.press('Existing');
    expect(f.button('保存任务').props.disabled).toBe(true);
    expect(f.byText('立即运行')).toHaveLength(0);
    expect(f.input('JavaScript 脚本')).toBeUndefined();
    await f.press('关闭');
    await f.press('新建定时任务');
    await f.press('频率');
    expect(f.byText('脚本触发')).toHaveLength(0);
    expect(f.api.mock.calls.some(call => call[2]?.view)).toBe(false);
    expect(f.mutations).toHaveLength(0);
  } finally {
    await f.unmount();
  }
});

it('keeps task fields in a shrinkable, keyboard-inset-aware scroll viewport', async () => {
  const f = await mount();
  try {
    await f.press('新建定时任务');
    const scroll = () => f.root.root.findAllByType(ScrollView)
      .find(node => node.props.automaticallyAdjustKeyboardInsets === true);
    expect(StyleSheet.flatten(scroll()?.props.style)).toMatchObject({flexShrink: 1, minHeight: 0});
    expect(scroll()?.findAllByType(TextInput).some(node => node.props.multiline)).toBe(true);
    expect(scroll()?.findAllByType(TextInput).some(node => node.props.placeholder === 'HH:mm')).toBe(true);
    await f.press('关闭');
    expect(scroll()).toBeUndefined();
  } finally {
    await f.unmount();
  }
});

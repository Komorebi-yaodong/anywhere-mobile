export type TaskField = {
  key: string;
  type: string;
  label?: string;
  options?: string[];
  example?: string;
  instruction?: string;
};

export function supportsScript(schema: TaskField[]) {
  return (
    schema.some(
      field => field.key === 'triggerType' && field.options?.includes('script'),
    ) &&
    schema.some(field => field.key === 'script' && field.type === 'code') &&
    ['scriptIntervalSeconds', 'scriptCron', 'scriptCooldownSeconds'].every(
      key => schema.some(field => field.key === key),
    )
  );
}

export function scriptDraft(
  draft: Record<string, unknown>,
  schema: TaskField[],
) {
  const field = schema.find(item => item.key === 'script');
  return {
    script: draft.script ?? field?.example ?? '',
    scriptCron: draft.scriptCron ?? '',
    scriptIntervalSeconds: draft.scriptIntervalSeconds ?? 30,
    scriptCooldownSeconds: draft.scriptCooldownSeconds ?? 0,
    description:
      typeof draft.description === 'string' && draft.description.trim()
        ? draft.description
        : field?.instruction || '{{script.text}}',
  };
}

export type ScriptCheck = {
  id: string;
  time: number;
  manual?: boolean;
  outcome: 'failed' | 'unchanged' | 'triggered' | 'pending' | 'discarded';
  message: string;
  requestCount?: number;
};
export type ScriptRequest = {
  time: number;
  method: string;
  address: string;
  durationMs: number;
  status?: number;
  statusText?: string;
  error?: string;
  tool?: string;
};
export type ScriptRun = ScriptCheck & {
  logs?: string[];
  details?: {
    stage: string;
    durationMs: number;
    requests: ScriptRequest[];
    logs: string[];
    output?: { trigger: boolean; message: string; fields: string[] };
  };
};
export type ScriptLog = {
  checks: ScriptCheck[];
  selected: ScriptRun | null;
  lastError: string;
  lastErrorAt: number | null;
  lastErrorId: string | null;
  summary: {
    running: boolean;
    nextCheckAt: number | null;
    cooldownUntil: number | null;
  };
  aiHistory: { time: number; status: string }[];
};
export const outcomes = {
  failed: '检查失败',
  unchanged: '暂无更新',
  triggered: '已触发',
  pending: '投递待确认',
  discarded: '未投递',
};
const stages: Record<string, string> = {
  schedule: '周期设置',
  script: '脚本执行',
  prompt: '生成指令',
  request: '发起请求',
  delivery: '指令投递',
};

export function checkTime(time: number) {
  const date = new Date(time);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}/${two(date.getMonth() + 1)}/${two(
    date.getDate(),
  )} ${two(date.getHours())}:${two(date.getMinutes())}:${two(
    date.getSeconds(),
  )}`;
}
export function runTitle(item: ScriptCheck) {
  const mode = item.manual == null ? '' : item.manual ? '手动' : '自动';
  return [checkTime(item.time), mode, outcomes[item.outcome]]
    .filter(Boolean)
    .join(' · ');
}
export function requestTitle(item: ScriptRequest) {
  const status = item.status
    ? `${item.status} ${item.statusText || ''}`.trim()
    : item.error
    ? '失败'
    : '成功';
  const time = `${checkTime(item.time).slice(-8)}.${String(
    item.time % 1000,
  ).padStart(3, '0')}`;
  return [time, item.method, status, `${item.durationMs} ms`].join('  ');
}
export function runError(run: ScriptRun) {
  if (run.outcome !== 'failed' && run.outcome !== 'pending') return '';
  const missing = run.message.match(
    /^missing_template_variable: (script\..+)$/,
  );
  const reason = missing
    ? `指令引用了 {{${missing[1]}}}，但本次 data 没有对应字段。`
    : '';
  return [stages[run.details?.stage || ''], reason, run.message]
    .filter(Boolean)
    .join('\n');
}
export function runOutput(run: ScriptRun) {
  const lines = [...(run.details?.logs ?? run.logs ?? [])];
  const output = run.details?.output;
  if (output) {
    lines.push(`trigger: ${output.trigger}`);
    if (output.message) lines.push(`message: ${output.message}`);
    if (output.fields.length)
      lines.push(
        '返回字段：' + output.fields.map(key => `data.${key}`).join(', '),
      );
  } else if (!runError(run) && run.message) lines.push(run.message);
  return lines.join('\n');
}
export function formatRun(name: string, run: ScriptRun) {
  const lines = [name, runTitle(run), runError(run)];
  if (run.details) {
    lines.push(`总耗时：${run.details.durationMs} ms`);
    for (const req of run.details.requests) {
      lines.push(
        [requestTitle(req), req.address, req.tool, req.error]
          .filter(Boolean)
          .join('  '),
      );
    }
  }
  lines.push(runOutput(run));
  return lines.filter(Boolean).join('\n');
}

const failures: Record<string, string> = {
  remote_script_busy: '此任务正在检查，请稍后查看运行日志。',
  remote_script_pending: '上次投递结果未确定，请在 Desktop 核对。',
  remote_script_check_expired: '这条检查记录已过期。',
  remote_script_placeholder_invalid:
    '脚本中的凭据占位符已变化，请重新打开任务。',
  remote_workspace_revision_conflict:
    '任务已在 Desktop 更新，请刷新后重新打开。',
  remote_management_invalid: '请检查任务目标和周期设置。',
  remote_task_local_storage_required: '请先在 Desktop 开启本地会话存储。',
  remote_method_unavailable: '当前 Desktop 不支持此功能。',
  remote_client_offline: 'Desktop 未连接。',
  remote_request_too_large: '任务内容超出传输限制。',
};
export function taskError(error: unknown, fallback: string) {
  const code =
    (error as { code?: string })?.code ||
    (error instanceof Error ? error.message : '');
  return (
    failures[code] || (code && !code.startsWith('remote_') ? code : fallback)
  );
}

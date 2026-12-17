const keyLabels: Record<string, string> = {
  arguments: '参数',
  code: '代码',
  command: '命令',
  content: '内容',
  conversation_id: '会话 ID',
  count: '数量',
  data: '数据',
  duration_ms: '时长（毫秒）',
  error: '错误',
  file_path: '文件',
  files: '文件列表',
  id: 'ID',
  items: '项目',
  message: '消息',
  message_id: '消息 ID',
  name: '名称',
  new_string: '新内容',
  ok: '成功',
  old_string: '原内容',
  output: '输出',
  path: '路径',
  pattern: '匹配模式',
  prompt: '提示词',
  query: '查询',
  result: '结果',
  results: '结果列表',
  skill: '技能',
  skills: '技能列表',
  status: '状态',
  subagent_id: '子代理 ID',
  success: '成功',
  task: '任务',
  tasks: '任务列表',
  text: '文本',
  total: '总数',
  url: '链接',
  value: '值',
};

const statusLabels: Record<string, string> = {
  choosing: '等待选择',
  completed: '已完成',
  executing: '执行中',
  failed: '失败',
  finished: '已完成',
  rejected: '已取消',
  cancelled: '已取消',
  error: '失败',
  waiting: '等待批准',
};

function labelFor(key: string): string {
  return keyLabels[key] || key.replace(/_/g, ' ');
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (!/^[[{"0-9-]|^(true|false|null)$/.test(trimmed)) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function textBlocks(value: unknown): string | null {
  if (Array.isArray(value)) {
    const parts = value.map(item => {
      if (typeof item === 'string') return item;
      if (!item || typeof item !== 'object') return '';
      const block = item as Record<string, unknown>;
      if (block.type === 'text' && typeof block.text === 'string') return block.text;
      if (Array.isArray(block.content)) return textBlocks(block.content) || '';
      return '';
    }).filter(Boolean);
    return parts.length ? parts.join('\n') : null;
  }
  if (value && typeof value === 'object') {
    const block = value as Record<string, unknown>;
    if (block.type === 'text' && typeof block.text === 'string') return block.text;
    if (typeof block.text === 'string' && Object.keys(block).every(key => key === 'type' || key === 'text')) return block.text;
  }
  return null;
}

function formatValue(value: unknown, depth = 0): string {
  const parsed = parseJson(value);
  if (typeof parsed === 'string') return parsed;
  if (parsed === null || parsed === undefined) return '无';
  if (typeof parsed === 'boolean') return parsed ? '是' : '否';
  if (typeof parsed === 'number') return String(parsed);
  if (Array.isArray(parsed)) {
    if (!parsed.length) return '无';
    const blocks = textBlocks(parsed);
    if (blocks !== null) return blocks;
    return parsed.map(item => `• ${formatValue(item, depth + 1).replace(/\n/g, '\n  ')}`).join('\n');
  }
  if (typeof parsed === 'object') {
    const entries = Object.entries(parsed as Record<string, unknown>);
    if (!entries.length) return '无';
    return entries.map(([key, item]) => {
      const rendered = formatValue(item, depth + 1);
      return rendered.includes('\n') ? `${labelFor(key)}：\n${rendered.replace(/^/gm, '  ')}` : `${labelFor(key)}：${rendered}`;
    }).join('\n');
  }
  return String(parsed);
}

export function formatToolArguments(value: unknown): string {
  return formatValue(value);
}

export function formatToolResult(value: unknown): string {
  const parsed = parseJson(value);
  if (typeof parsed === 'string') return parsed;
  const blocks = textBlocks(parsed);
  if (blocks !== null) return blocks;
  return formatValue(parsed);
}

export function toolStatusLabel(status: string, hasResult: boolean, pending = false): string {
  if (pending || status === 'choosing') return '等待选择';
  return statusLabels[status] || (hasResult ? '已完成' : status || '处理中');
}

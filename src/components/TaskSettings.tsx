import {TaskScriptDetails, type ScriptPanel} from './TaskScriptDetails';
import {TaskScriptControls} from './TaskScriptControls';
import {scriptDraft, supportsScript, taskError, type TaskField} from '../domain/taskScript';
import {dailyTimes, monthlySchedules} from '../domain/taskSchedule';
import {readSettings, peekSettings, storeSettings} from '../services/settingsCache';
import {useSettingsCatalog} from '../hooks/useSettingsCatalog';
import {TextInput, Switch, ActivityIndicator} from './ThemedNative';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Modal, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';

import type {RemoteRequest} from '../remote/api';
import {AppIcon} from './AppIcon';
import {sortByName} from './nameSort';
import {useThemedStyles} from './theme';

type Option = {value: string; label: string};
type Field = TaskField;
type Task = {id: string; name: string; enabled: boolean; revision?: string; schedule?: string};
type Catalog = {ok: true; section: 'tasks'; schema: Field[]; options: Record<string, Option[]>; items?: Task[]; id?: string; revision?: string; value?: Record<string, unknown>};
type Editor = {creating: boolean; detail: Catalog; id: string; draft: Record<string, unknown>; dirty?: boolean} | null;
type SavedTask = {item?: Task; detail?: Catalog};
type Picker = {key: string; title: string; options: Option[]; values: string[]; multiple?: boolean; onChange: (values: string[]) => void} | null;

const C = {background: '#FAF8F3', surface: '#FFFFFF', surfaceMuted: '#F2F0E9', text: '#292724', muted: '#79746C', line: '#E7E1D8', primary: '#C96849', primarySoft: '#F9E5DB', success: '#478561', danger: '#B84E52', overlay: 'rgba(39,36,31,.34)'};
const triggerLabels: Record<string, string> = {interval: '按间隔', daily: '每天', weekly: '每周', monthly: '每月', single: '单次'};
const routeLabels: Record<string, string> = {general: '通用', superior: '高级', fast: '快速'};
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function string(value: unknown) { return typeof value === 'string' ? value : ''; }
function strings(value: unknown) { return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []; }
function message(error: unknown, fallback: string) { return error instanceof Error ? error.message : fallback; }
function valueLabel(options: Option[], value: unknown, fallback = '请选择') { return options.find(item => item.value === value)?.label || string(value) || fallback; }

function taskEditorRules(draft: Record<string, unknown>, schema: Field[]) {
  const conversationTask = Boolean(draft.conversationId) || draft.promptKey === '';
  const canSetAutoSave = !conversationTask && schema.some(field => field.key === 'autoSave' && field.type === 'boolean');
  const canSetProject = canSetAutoSave && draft.autoSave === true && schema.some(field => field.key === 'autoSaveProjectId' && field.type === 'project');
  return {conversationTask, canSetAutoSave, canSetProject};
}

function supportsTaskWindowSetting(catalog: Catalog) {
  return catalog.schema.some(field => field.key === 'showWindow' && field.type === 'boolean');
}

function defaultTask(): Record<string, unknown> {
  return {name: '', description: '', enabled: true, promptKey: '__DEFAULT__', triggerType: 'daily', dailyTime: '09:00', intervalMinutes: 60, intervalStartTime: '', weeklyDays: [1], weeklyTime: '09:00', monthlyDays: [1], monthlyTime: '09:00', singleDate: '', singleTime: '09:00', modelRoute: 'general', extraMcp: [], extraSkills: [], autoSaveProjectId: '', autoSave: true, showWindow: true, autoClose: false};
}

export function TaskSettings({desktopId, request, onChanged, refreshSignal}: {desktopId: string; request: RemoteRequest; onChanged: () => void; refreshSignal: number}) {
  const s = useThemedStyles(styles);
  const {catalog, reload, setCatalog, refreshing} = useSettingsCatalog<Catalog>(request, desktopId, 'management.catalog', {section: 'tasks'});
  const [editor, setEditor] = useState<Editor>(null);
  const [picker, setPicker] = useState<Picker>(null);
  const [panel, setPanel] = useState<ScriptPanel | null>(null);
  const [busy, setBusy] = useState(false);
  const pendingIds = useRef(new Set<string>());
  const [pending, setPending] = useState<string[]>([]);
  const [error, setError] = useState('');
  const writing = useRef(false);
  const scope = useRef(0);
  useEffect(() => {
    const generation = ++scope.current;
    setEditor(null); setPicker(null); setPanel(null); setError(''); setBusy(false);
    pendingIds.current.clear(); setPending([]);
    writing.current = false;
    return () => {scope.current = generation + 1;};
  }, [desktopId, request]);

  const load = useCallback(async (force = true) => {
    if (force) setBusy(true); setError('');
    try {await reload(force);}
    catch (cause) {setError(message(cause, '读取定时任务失败，请在顶部刷新后重试。'));}
    finally {if (force) setBusy(false);}
  }, [reload]);
  useEffect(() => {load(false).catch(() => undefined);}, [load, refreshSignal]);

  const closeEditor = () => {if (!writing.current) {setPicker(null); setEditor(null); setError('');}};
  const open = async (id: string) => {
    const generation = scope.current;
    setPicker(null);
    setBusy(true); setError('');
    try {
      const cached = peekSettings<Catalog>(request, desktopId, 'management.catalog', {section: 'tasks', id});
      const listed = catalog?.items?.find(item => item.id === id);
      const cachedSchemaMatches = cached && (!catalog || (
        supportsTaskWindowSetting(cached) === supportsTaskWindowSetting(catalog) &&
        supportsScript(cached.schema) === supportsScript(catalog.schema)
      ));
      const detail = cached && cachedSchemaMatches && (!listed?.revision || cached.revision === listed.revision)
        ? cached
        : await readSettings<Catalog>(request, desktopId, 'management.catalog', {section: 'tasks', id}, Boolean(cached));
      if (scope.current !== generation) return;
      const draft: Record<string, unknown> = {...defaultTask(), ...detail.value, autoSave: detail.value?.autoSave === true};
      if (draft.triggerType === 'script' && supportsScript(detail.schema)) {
        // Keep the source in this editor, never in persisted settings snapshots.
        const source = await request<{revision: string; script: string}>(desktopId, 'management.catalog', {
          section: 'tasks', view: 'scriptSource', id, expectedRevision: detail.revision,
        });
        if (scope.current !== generation) return;
        if (source.revision !== detail.revision || typeof source.script !== 'string') throw Error('remote_workspace_revision_conflict');
        draft.script = source.script;
      }
      setEditor({creating: false, detail, id, draft});
    } catch (cause) {
      if (generation === scope.current) setError(taskError(cause, '无法读取任务设置。'));
    } finally {if (generation === scope.current) setBusy(false);}
  };
  const create = () => {
    if (!catalog) return;
    setPicker(null); setError('');
    setEditor({creating: true, detail: catalog, id: '', draft: defaultTask()});
  };
  const update = (patch: Record<string, unknown>) => {
    if ('promptKey' in patch || 'conversationId' in patch || patch.autoSave === false) setPicker(null);
    if (writing.current) return;
    setEditor(current => {
      if (!current) return current;
      const {canSetAutoSave, canSetProject} = taskEditorRules(current.draft, current.detail.schema);
      if (('autoSave' in patch && !canSetAutoSave) || ('autoSaveProjectId' in patch && !canSetProject)) return current;
      const draft = {...current.draft, ...patch};
      if (patch.triggerType === 'script' && supportsScript(current.detail.schema)) {
        if (current.creating && draft.script === undefined) draft.enabled = false;
        Object.assign(draft, scriptDraft(draft, current.detail.schema));
      }
      return {...current, draft, dirty: true};
    });
  };
  const applySaved = (reply: SavedTask, id: string) => {
    const detail = reply.detail;
    if (detail) storeSettings(request, desktopId, 'management.catalog', {section: 'tasks', id}, {...detail, options: detail.options || catalog?.options || {}});
    const item = reply.item || (detail ? {id, name: string(detail.value?.name) || id, enabled: detail.value?.enabled === true, revision: detail.revision} : null);
    if (item) setCatalog(current => current ? {...current, items: [...(current.items || []).filter(value => value.id !== id), item]} : current);
    else reload(true).catch(() => undefined);
  };
  const toggle = async (task: Task) => {
    const generation = scope.current;
    if (pendingIds.current.has(task.id)) return;
    pendingIds.current.add(task.id); setPending([...pendingIds.current]); setError('');
    setCatalog(current => current ? {...current, items: current.items?.map(item => item.id === task.id ? {...item, enabled: !item.enabled} : item)} : current);
    try {
      const detail = task.revision ? null : await readSettings<Catalog>(request, desktopId, 'management.catalog', {section: 'tasks', id: task.id});
      if (generation !== scope.current) return;
      const reply = await request<SavedTask>(desktopId, 'management.mutate', {section: 'tasks', id: task.id, operation: 'patch', expectedRevision: task.revision || detail?.revision, patch: {enabled: !task.enabled}}, 60_000);
      if (generation !== scope.current) return;
      applySaved(reply, task.id); onChanged();
    } catch (cause) {
      if (generation !== scope.current) return;
      setCatalog(current => current ? {...current, items: current.items?.map(item => item.id === task.id ? task : item)} : current);
      setError(message(cause, '无法更新任务开关。')); reload(true).catch(() => undefined);
    } finally {
      if (generation === scope.current) {pendingIds.current.delete(task.id); setPending([...pendingIds.current]);}
    }
  };
  const save = async (runAfterSave = false) => {
    if (!editor || busy || writing.current) return;
    const generation = scope.current;
    const name = string(editor.draft.name).trim();
    if (!name) { setError('请输入任务名称。'); return; }
    const {conversationTask, canSetAutoSave, canSetProject} = taskEditorRules(editor.draft, editor.detail.schema);
    if (conversationTask && !editor.draft.conversationId) {setError('请选择目标会话。'); return;}
    const id = editor.creating ? name : editor.id;
    const frequency = string(editor.draft.triggerType);
    const scripted = frequency === 'script';
    if (scripted && !supportsScript(editor.detail.schema)) return;
    const activeKeys: Record<string, string[]> = {script: ['script', 'scriptCron', 'scriptIntervalSeconds', 'scriptCooldownSeconds'], daily: ['dailyTime', 'dailyTimes'], weekly: ['weeklyDays', 'weeklyTime'], monthly: ['monthlyDays', 'monthlyTime', 'monthlySchedules'], interval: ['intervalMinutes', 'intervalStartTime'], single: ['singleDate', 'singleTime']};
    const scheduleKeys = new Set(Object.values(activeKeys).flat());
    const patch = Object.fromEntries(Object.entries(editor.draft).filter(([key, value]) => editor.detail.schema.some(field => field.key === key) && (!scheduleKeys.has(key) || activeKeys[frequency]?.includes(key)) && !(key === 'intervalStartTime' && value === '')));
    if (scripted) {
      if (typeof patch.script !== 'string') {setError('请重新打开任务，读取脚本后再保存。'); return;}
      const cron = string(patch.scriptCron).trim();
      if (editor.draft.cronMode && !cron) {setError('请输入 Cron 表达式。'); return;}
      if (cron) {
        patch.scriptCron = cron;
        delete patch.scriptIntervalSeconds;
      } else {
        patch.scriptIntervalSeconds = Number(patch.scriptIntervalSeconds ?? 30);
        patch.scriptCron = '';
      }
      patch.scriptCooldownSeconds = Number(patch.scriptCooldownSeconds ?? 0);
    }
    if (!canSetAutoSave) delete patch.autoSave;
    if (!canSetProject) delete patch.autoSaveProjectId;
    if (Array.isArray(patch.dailyTimes)) delete patch.dailyTime;
    if (Array.isArray(patch.monthlySchedules)) {delete patch.monthlyDays; delete patch.monthlyTime;}

    writing.current = true;
    setBusy(true); setError('');
    let running = false;
    try {
      let revision = editor.detail.revision;
      if (!runAfterSave || editor.creating || editor.dirty) {
        const reply = await request<SavedTask>(desktopId, 'management.mutate', {
          section: 'tasks', id, operation: editor.creating ? 'create' : 'patch',
          ...(editor.creating ? {} : {expectedRevision: revision}), patch,
        }, 60_000);
        if (generation !== scope.current) return;
        applySaved(reply, id);
        onChanged();
        if (!runAfterSave) {setEditor(null); setPicker(null); return;}
        revision = reply.detail?.revision || reply.item?.revision;
        if (!revision) throw Error('请刷新任务后再运行。');
        setEditor({...editor, creating: false, id, dirty: false,
          detail: {...editor.detail, ...reply.detail, id, revision, options: editor.detail.options}});
      }
      if (!scripted || generation !== scope.current) return;
      if (!revision) throw Error('请刷新任务后再运行。');
      running = true;
      const result = await request<{checkId?:string}>(desktopId, 'management.mutate', {
        section:'tasks', operation:'runScript', id, expectedRevision:revision,
      }, 120_000);
      if (generation !== scope.current) return;
      if (!result.checkId) throw Error('运行结果待确认，请查看运行日志。');
      setPanel({kind:'log', id, checkId:result.checkId});
    } catch (cause) {
      if (generation === scope.current) setError(taskError(cause, running ? '请查看运行日志确认本次结果。' : '保存任务失败，请检查时间和频率。'));
    } finally {
      if (generation === scope.current) {writing.current = false; setBusy(false);}
    }
  };
  const remove = () => {
    if (!editor || editor.creating || busy || writing.current) return;
    const generation = scope.current;
    setBusy(true); setError('');
    request(desktopId, 'management.mutate', {section: 'tasks', id: editor.id, operation: 'delete', expectedRevision: editor.detail.revision, confirmed: true}, 60_000)
      .then(() => { if (generation !== scope.current) return; const id = editor.id; closeEditor(); setCatalog(current => current ? {...current, items: current.items?.filter(item => item.id !== id)} : current); onChanged(); })
      .catch(cause => {if (generation === scope.current) setError(taskError(cause, '删除任务失败。'));})
      .finally(() => {if (generation === scope.current) setBusy(false);});
  };
  const tasks = sortByName(catalog?.items || []);
  return <View style={s.root}>
    {error && !editor ? <Text style={s.error}>{error}</Text> : null}
    {(busy || refreshing) && !catalog ? <ActivityIndicator color={C.primary} /> : null}
    <ScrollView style={s.scroll} contentContainerStyle={s.list} keyboardShouldPersistTaps="handled">
      {tasks.map(task => <View key={task.id} style={s.taskCard}>
        <Pressable style={s.taskPress} onPress={() => open(task.id)} disabled={busy}>
          <View style={s.icon}><AppIcon name="tasks" size={20} color={C.primary} /></View>
          <View style={s.taskCopy}><Text numberOfLines={1} style={s.taskName}>{task.name || task.id}</Text><Text numberOfLines={1} style={s.taskMeta}>{task.schedule || (task.enabled ? '已启用' : '已停用')}</Text></View>
        </Pressable>
        <Switch value={task.enabled} disabled={busy || pending.includes(task.id)} trackColor={{false: C.line, true: '#B9D8C3'}} thumbColor={task.enabled ? C.success : C.surface} onValueChange={() => toggle(task)} />
      </View>)}
      {!busy && catalog && !tasks.length ? <View style={s.empty}><Text style={s.emptyTitle}>暂无定时任务</Text></View> : null}
    </ScrollView>
    <Pressable style={s.add} onPress={create} disabled={busy || !catalog}><AppIcon name="＋" size={19} color="#fff" /><Text style={s.addText}>新建定时任务</Text></Pressable>
    <TaskEditor editor={editor} busy={busy} error={error} picker={picker} onPicker={setPicker} onClose={closeEditor} onUpdate={update} onSave={() => save()} onRun={() => save(true)} onDelete={remove}
      onPanel={setPanel}>
      {panel && editor ? <TaskScriptDetails panel={panel} desktopId={desktopId} request={request} taskName={string(editor.draft.name)} onClose={()=>setPanel(null)} /> : null}
    </TaskEditor>
  </View>;
}

function TaskEditor({editor, busy, error, picker, onPicker, onClose, onUpdate, onSave, onRun, onDelete, onPanel, children}: {editor: Editor; busy: boolean; error: string; onRun: () => void; onPanel: (panel: ScriptPanel) => void; children: React.ReactNode; picker: Picker; onPicker: (value: Picker) => void; onClose: () => void; onUpdate: (patch: Record<string, unknown>) => void; onSave: () => void; onDelete: () => void}) {
  const s = useThemedStyles(styles);
  if (!editor) return null;
  const draft = editor.draft;
  const options = editor.detail.options || {};
  const {conversationTask, canSetAutoSave, canSetProject} = taskEditorRules(draft, editor.detail.schema);
  const supportsShowWindow = supportsTaskWindowSetting(editor.detail);
  const trigger = string(draft.triggerType) || 'daily';
  const available = supportsScript(editor.detail.schema);
  const scripted = trigger === 'script';
  const labels = available ? {...triggerLabels, script:'脚本触发'} : triggerLabels;
  const choose = (title: string, key: string, values: string[], choices: Option[], multiple = false) => onPicker({key, title, options: choices, values, multiple, onChange: next => onUpdate({[key]: multiple ? (key === 'weeklyDays' || key === 'monthlyDays' ? next.map(Number) : next) : next[0] || '', ...(key === 'promptKey' ? {conversationId: ''} : key === 'conversationId' ? {promptKey: ''} : {})})});
  const multiNumbers = (label: string, key: 'weeklyDays' | 'monthlyDays', optionsFor: Option[]) => <Pressable style={s.selectRow} onPress={() => choose(label, key, strings((draft[key] as number[] | undefined)?.map(String)), optionsFor, true)}><Text style={s.label}>{label}</Text><View style={s.selectRight}><Text numberOfLines={1} style={s.selectText}>{(draft[key] as number[] || []).map(value => optionsFor.find(item => item.value === String(value))?.label || value).join('、') || '请选择'}</Text><AppIcon name="›" size={17} color={C.muted} /></View></Pressable>;
  const weeklyOptions = weekdays.map((label, value) => ({value: String(value), label}));
  const monthlyOptions = Array.from({length: 31}, (_, index) => ({value: String(index + 1), label: `${index + 1} 日`}));
  return <Modal visible transparent animationType="slide" onRequestClose={onClose}><View style={s.overlay}><View style={s.editor}>
    <View style={s.editorHeader}><Text style={s.editorTitle}>{editor.creating ? '新建定时任务' : '编辑定时任务'}</Text><Pressable onPress={onClose} disabled={busy}><Text style={s.link}>关闭</Text></Pressable></View>
    {error ? <Text style={s.error}>{error}</Text> : null}
    <ScrollView style={s.editorViewport} contentContainerStyle={s.editorScroll} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" pointerEvents={busy ? 'none' : 'auto'}>
      <View style={s.field}><Text style={s.label}>任务名称</Text><TextInput accessibilityLabel="任务名称" editable={!busy} value={string(draft.name)} onChangeText={name => onUpdate({name})} placeholder="例如：每日整理" placeholderTextColor={C.muted} style={s.input} /></View>
      <View style={s.field}><Text style={s.label}>任务内容</Text><TextInput accessibilityLabel="任务内容" editable={!busy} value={string(draft.description)} onChangeText={description => onUpdate({description})} placeholder={scripted ? '{{script.text}}' : '输入要执行的内容'} placeholderTextColor={C.muted} style={[s.input, s.multiline]} multiline textAlignVertical="top" /></View>
      <Toggle label="启用任务" value={draft.enabled === true} onChange={enabled => onUpdate({enabled})} />
      {supportsShowWindow ? <Toggle label="在 Desktop 显示新会话窗口" value={draft.showWindow !== false} onChange={showWindow => onUpdate({showWindow})} /> : null}
      <Pressable style={s.selectRow} onPress={() => onUpdate(conversationTask ? {conversationId: '', promptKey: '__DEFAULT__'} : {conversationId: '', promptKey: ''})}><Text style={s.label}>目标类型</Text><Text style={s.selectText}>{conversationTask ? '本地会话' : '智能体'}</Text></Pressable>
      {conversationTask ? <Pressable style={s.selectRow} disabled={!options.conversation?.length} onPress={() => choose('选择目标会话', 'conversationId', [string(draft.conversationId)], options.conversation || [])}><Text style={s.label}>目标会话</Text><View style={s.selectRight}><Text style={s.selectText}>{valueLabel(options.conversation || [], draft.conversationId, '需开启本地存储并保存会话')}</Text><AppIcon name="›" size={17} color={C.muted} /></View></Pressable> : (
      <Pressable style={s.selectRow} onPress={() => choose('选择助手', 'promptKey', [string(draft.promptKey)], options.assistant || [])}><Text style={s.label}>助手</Text><View style={s.selectRight}><Text numberOfLines={1} style={s.selectText}>{valueLabel(options.assistant || [], draft.promptKey, '默认助手')}</Text><AppIcon name="›" size={17} color={C.muted} /></View></Pressable>
      )}

      <Pressable style={s.selectRow} disabled={scripted && !available} onPress={() => choose('执行频率', 'triggerType', [trigger], Object.entries(labels).map(([value, label]) => ({value, label})))}><Text style={s.label}>频率</Text><View style={s.selectRight}><Text style={s.selectText}>{scripted ? '脚本触发' : triggerLabels[trigger] || trigger}</Text><AppIcon name="›" size={17} color={C.muted} /></View></Pressable>
      {scripted && available ? <TaskScriptControls draft={draft} busy={busy} saved={!editor.creating && editor.detail.value?.triggerType === 'script'} onUpdate={onUpdate}
        onGuide={() => onPanel({kind:'guide'})} onLog={() => onPanel({kind:'log',id:editor.id})} /> : null}
      {scripted && !available ? <Text style={s.taskMeta}>更新 Desktop 后可编辑脚本任务。</Text> : null}
      {trigger === 'interval' ? <><NumberField label="间隔分钟" value={draft.intervalMinutes} onChange={intervalMinutes => onUpdate({intervalMinutes})} /><TimeField label="开始时间（可选）" value={string(draft.intervalStartTime)} onChange={intervalStartTime => onUpdate({intervalStartTime})} /></> : null}
      {trigger === 'daily' ? editor.detail.schema.some(field => field.key === 'dailyTimes') ? <View style={s.field}>
        <Text style={s.label}>每日触发时间</Text>
        {dailyTimes(draft).map((time, index) => <View key={index} style={s.selectRow}><TimeField label={`时间 ${index + 1}`} value={time} onChange={value => onUpdate({dailyTimes: dailyTimes(draft).map((item, idx) => idx === index ? value : item)})} /><Pressable onPress={() => onUpdate({dailyTimes: dailyTimes(draft).filter((_, idx) => idx !== index)})}><Text style={s.deleteText}>删除</Text></Pressable></View>)}
        <Pressable onPress={() => onUpdate({dailyTimes: [...dailyTimes(draft), '09:00']})}><Text style={s.link}>＋ 添加时间</Text></Pressable>
      </View> : <TimeField label="每日时间" value={string(draft.dailyTime)} onChange={dailyTime => onUpdate({dailyTime})} /> : null}
      {trigger === 'weekly' ? <>{multiNumbers('执行星期', 'weeklyDays', weeklyOptions)}<TimeField label="每周时间" value={string(draft.weeklyTime)} onChange={weeklyTime => onUpdate({weeklyTime})} /></> : null}
      {trigger === 'monthly' ? editor.detail.schema.some(field => field.key === 'monthlySchedules') ? <View style={s.field}>
        <Text style={s.label}>每月日期与时间</Text>
        {monthlySchedules(draft).map((slot, index) => <View key={index} style={s.field}>
          <Pressable style={s.selectRow} onPress={() => onPicker({key: 'monthlySchedules', title: '执行日期', options: monthlyOptions, values: [String(slot.day)], onChange: values => onUpdate({monthlySchedules: monthlySchedules(draft).map((item, idx) => idx === index ? {...item, day: Number(values[0])} : item)})})}><Text style={s.label}>{slot.day} 日</Text><AppIcon name="›" size={17} color={C.muted} /></Pressable>
          <TimeField label="触发时间" value={slot.time} onChange={time => onUpdate({monthlySchedules: monthlySchedules(draft).map((item, idx) => idx === index ? {...item, time} : item)})} />
          <Pressable onPress={() => onUpdate({monthlySchedules: monthlySchedules(draft).filter((_, idx) => idx !== index)})}><Text style={s.deleteText}>删除时间项</Text></Pressable>
        </View>)}
        <Pressable onPress={() => onUpdate({monthlySchedules: [...monthlySchedules(draft), {day: 1, time: '09:00'}]})}><Text style={s.link}>＋ 添加日期与时间</Text></Pressable>
        <Text style={s.taskMeta}>每项独立触发，当月不存在的日期自动跳过。</Text>
      </View> : <>{multiNumbers('执行日期', 'monthlyDays', monthlyOptions)}<TimeField label="每月时间" value={string(draft.monthlyTime)} onChange={monthlyTime => onUpdate({monthlyTime})} /></> : null}
      {trigger === 'single' ? <><View style={s.field}><Text style={s.label}>执行日期</Text><TextInput value={string(draft.singleDate)} onChangeText={singleDate => onUpdate({singleDate})} placeholder="YYYY-MM-DD" placeholderTextColor={C.muted} style={s.input} /></View><TimeField label="执行时间" value={string(draft.singleTime)} onChange={singleTime => onUpdate({singleTime})} /></> : null}
      {!draft.conversationId && draft.promptKey === '__DEFAULT__' ? <Pressable style={s.selectRow} onPress={() => choose('默认智能体模型能力（可选）', 'modelRoute', [string(draft.modelRoute) || 'general'], Object.entries(routeLabels).map(([value, label]) => ({value, label})))}><Text style={s.label}>模型能力（可选）</Text><View style={s.selectRight}><Text style={s.selectText}>{routeLabels[string(draft.modelRoute)] || '通用'}</Text><AppIcon name="›" size={17} color={C.muted} /></View></Pressable> : null}
      <Pressable style={s.selectRow} onPress={() => choose('额外 MCP', 'extraMcp', strings(draft.extraMcp), options.mcp || [], true)}><Text style={s.label}>额外 MCP</Text><View style={s.selectRight}><Text numberOfLines={1} style={s.selectText}>{strings(draft.extraMcp).length ? `${strings(draft.extraMcp).length} 项` : '不添加'}</Text><AppIcon name="›" size={17} color={C.muted} /></View></Pressable>
      <Pressable style={s.selectRow} onPress={() => choose('额外 Skill', 'extraSkills', strings(draft.extraSkills), options.skills || [], true)}><Text style={s.label}>额外 Skill</Text><View style={s.selectRight}><Text numberOfLines={1} style={s.selectText}>{strings(draft.extraSkills).length ? `${strings(draft.extraSkills).length} 项` : '不添加'}</Text><AppIcon name="›" size={17} color={C.muted} /></View></Pressable>
      {canSetAutoSave ? <Toggle label="自动保存对话记录" value={draft.autoSave === true} onChange={autoSave => onUpdate({autoSave})} /> : null}
      {canSetProject ? <Pressable style={s.selectRow} onPress={() => choose('保存项目', 'autoSaveProjectId', [string(draft.autoSaveProjectId)], options.project || [])}>
        <Text style={s.label}>保存项目</Text><View style={s.selectRight}><Text numberOfLines={1} style={s.selectText}>{valueLabel(options.project || [], draft.autoSaveProjectId, '不分组')}</Text><AppIcon name="›" size={17} color={C.muted} /></View>
      </Pressable> : null}
      <Toggle label="完成后关闭" value={draft.autoClose === true} onChange={autoClose => onUpdate({autoClose})} />
    </ScrollView>
    <View style={s.editorBottom}>
      {!editor.creating ? <Pressable style={s.delete} onPress={onDelete} disabled={busy}><Text style={s.deleteText}>删除</Text></Pressable> : null}
      {scripted && available ? <Pressable style={[s.save, s.run]} onPress={onRun} disabled={busy}><Text style={s.link}>立即运行</Text></Pressable> : null}
      <Pressable style={[s.save, (busy || (scripted && !available)) && s.disabled]} onPress={onSave} disabled={busy || (scripted && !available)}><Text style={s.saveText}>{busy ? '处理中…' : '保存任务'}</Text></Pressable>
    </View>
    {children}
    <TaskPicker picker={picker?.key === 'autoSaveProjectId' && !canSetProject ? null : picker} onClose={() => onPicker(null)} />
  </View></View></Modal>;
}

function TaskPicker({picker, onClose}: {picker: Picker; onClose: () => void}) {
  const s = useThemedStyles(styles);
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => setSelected(picker?.values || []), [picker]);
  if (!picker) return null;
  const select = (value: string) => setSelected(current => picker.multiple
    ? (current.includes(value) ? current.filter(item => item !== value) : [...current, value])
    : [value]);
  return <Modal visible transparent animationType="fade" onRequestClose={onClose}><View style={s.pickerOverlay}><View style={s.picker}><Text style={s.editorTitle}>{picker.title}</Text><ScrollView style={s.pickerScroll}>{picker.options.map(option => { const active = selected.includes(option.value); return <Pressable key={option.value} style={[s.option, active && s.optionActive]} onPress={() => select(option.value)}><Text style={s.optionText}>{option.label}</Text><Text style={s.optionCheck}>{active ? '✓' : ''}</Text></Pressable>; })}</ScrollView><View style={s.pickerActions}><Pressable style={s.pickerCancel} onPress={onClose}><Text style={s.pickerCancelText}>取消</Text></Pressable><Pressable style={s.pickerConfirm} onPress={() => { picker.onChange(selected); onClose(); }}><Text style={s.pickerConfirmText}>确定</Text></Pressable></View></View></View></Modal>;
}


function TimeField({label, value, onChange}: {label: string; value: string; onChange: (value: string) => void}) { const s = useThemedStyles(styles); return <View style={s.field}><Text style={s.label}>{label}</Text><TextInput value={value} onChangeText={onChange} placeholder="HH:mm" placeholderTextColor={C.muted} style={s.input} keyboardType="numbers-and-punctuation" /></View>; }
function NumberField({label, value, onChange}: {label: string; value: unknown; onChange: (value: number) => void}) { const s = useThemedStyles(styles); return <View style={s.field}><Text style={s.label}>{label}</Text><TextInput value={String(value || '')} onChangeText={raw => onChange(Number(raw) || 0)} keyboardType="number-pad" style={s.input} /></View>; }
function Toggle({label, value, onChange}: {label: string; value: boolean; onChange: (value: boolean) => void}) { const s = useThemedStyles(styles); return <Pressable style={s.toggle} onPress={() => onChange(!value)}><Text style={s.label}>{label}</Text><Switch accessibilityLabel={label} value={value} onValueChange={onChange} trackColor={{false: C.line, true: '#B9D8C3'}} thumbColor={value ? C.success : C.surface} /></Pressable>; }

const styles = StyleSheet.create({
  run: {backgroundColor:C.primarySoft},
  root: {flex: 1, minHeight: 0, backgroundColor: C.background}, error: {paddingHorizontal: 18, paddingTop: 8, color: C.danger, fontSize: 13}, scroll: {flex: 1, minHeight: 0}, list: {padding: 16, paddingTop: 8, paddingBottom: 18, gap: 10},
  pickerOverlay: {flex: 1, justifyContent: 'flex-end', backgroundColor: C.overlay}, picker: {maxHeight: '76%', gap: 10, padding: 20, borderTopLeftRadius: 26, borderTopRightRadius: 26, backgroundColor: C.background}, pickerScroll: {maxHeight: 380}, option: {minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 7, paddingHorizontal: 13, borderRadius: 14, backgroundColor: C.surfaceMuted}, optionActive: {backgroundColor: C.primarySoft, borderWidth: 1, borderColor: C.primary}, optionText: {flex: 1, color: C.text, fontSize: 14}, optionCheck: {width: 22, color: C.primary, fontSize: 16, fontWeight: '600', textAlign: 'right'}, pickerActions: {flexDirection: 'row', gap: 10}, pickerCancel: {flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 15, backgroundColor: C.surfaceMuted}, pickerCancelText: {color: C.text, fontWeight: '600'}, pickerConfirm: {flex: 1.2, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 15, backgroundColor: C.primary}, pickerConfirmText: {color: '#fff', fontWeight: '600'},
  taskCard: {minHeight: 70, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 13, borderRadius: 19, borderWidth: 1, borderColor: C.line, backgroundColor: C.surface}, taskPress: {flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 11}, icon: {width: 40, height: 40, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: C.primarySoft}, taskCopy: {flex: 1, minWidth: 0, gap: 4}, taskName: {color: C.text, fontSize: 15, fontWeight: '600'}, taskMeta: {color: C.muted, fontSize: 12}, empty: {marginTop: 10, padding: 22, alignItems: 'center', borderRadius: 18, backgroundColor: C.surfaceMuted}, emptyTitle: {fontSize: 14, color: C.muted},
  add: {minHeight: 52, marginHorizontal: 16, marginTop: 6, marginBottom: 13, borderRadius: 17, backgroundColor: C.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8}, addText: {color: '#fff', fontWeight: '600'},
  overlay: {flex: 1, justifyContent: 'flex-end', backgroundColor: C.overlay}, editor: {maxHeight: '93%', flexShrink: 1, minHeight: 0, borderTopLeftRadius: 28, borderTopRightRadius: 28, backgroundColor: C.background}, editorHeader: {height: 58, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: C.line}, editorTitle: {fontSize: 17, fontWeight: '600', color: C.text}, editorViewport: {flexShrink: 1, minHeight: 0}, editorScroll: {padding: 18, gap: 12}, field: {gap: 7}, label: {fontSize: 14, fontWeight: '600', color: C.text}, input: {minHeight: 48, paddingHorizontal: 13, borderWidth: 1, borderColor: C.line, borderRadius: 14, backgroundColor: C.surface, color: C.text}, multiline: {minHeight: 112, paddingTop: 11}, selectRow: {minHeight: 55, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: C.line}, selectRight: {flex: 1, minWidth: 0, flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 3}, selectText: {maxWidth: 190, color: C.muted, fontSize: 13}, toggle: {minHeight: 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: C.line}, editorBottom: {flexDirection: 'row', gap: 10, padding: 14, borderTopWidth: StyleSheet.hairlineWidth, borderColor: C.line}, save: {flex: 1, minHeight: 49, alignItems: 'center', justifyContent: 'center', borderRadius: 16, backgroundColor: C.primary}, saveText: {color: '#fff', fontWeight: '600'}, delete: {minHeight: 49, minWidth: 74, alignItems: 'center', justifyContent: 'center', borderRadius: 16, backgroundColor: '#F6E3E3'}, deleteText: {color: C.danger, fontWeight: '600'}, disabled: {opacity: .45}, link: {color: C.primary, fontWeight: '600'},
});

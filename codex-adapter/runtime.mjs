import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Config } from '../lib/config.js';
import { installTools } from '../lib/tools.js';
import { installInjection, messageText } from '../lib/injector.js';
import { collectTurnDraft } from '../lib/lifecycle.js';
import { WorkspaceDaemon } from '../lib/daemon.js';
import { getSession, peekSession, takeDrafts, dropSession } from '../lib/session.js';
import { acquireWorkspace, acquireBucketRuntime, releaseAllWorkspaces, resolveBucket } from '../lib/workspace.js';
import { applyPresetTuning, setTuningFile, dropSessionTuning, setTuning, tuningSnapshot } from '../lib/tuning.js';
import { FIXED_CONTRACT_TEXT } from '../lib/prompt.js';
import { workspacePaths, Logger } from '../lib/runtime.js';
import { settings, atomicJson, readJson } from './config.mjs';
import { resolveProject, pathKey } from './routing.mjs';
import { readTranscriptTail } from './transcript.mjs';

const MUTATIONS = new Set(['memo_write', 'memo_update', 'memo_supersede', 'memo_merge', 'memo_approve', 'memo_discard', 'memo_tuning']);
const hash = (text) => createHash('sha256').update(text).digest('hex');
function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalJson(value[key])]));
  }
  return value;
}

export class CodexRuntime {
  constructor(options = settings()) {
    this.options = options;
    this.config = Config(options.config);
    this.sessions = new Map();
    this.daemons = new Map();
    this.tools = new Map();
    this.logger = new Logger(join(options.stateRoot, 'runtime.log'));
    this.log = (level, message) => this.logger[level](message);
    setTuningFile(join(options.stateRoot, 'tuning.json'));
    applyPresetTuning(this.config);
    this.toolContext = new AsyncLocalStorage();
    const deps = { config: this.config, getWorkspace: (cwd) => this.toolContext.getStore() || this.workspace(cwd), log: this.log };
    installTools({ tools: { register: (tool) => { this.tools.set(tool.name, tool); return () => {}; } } }, deps);
    installInjection({ on: (name, listener) => { if (name === 'agent/pre-step') this.inject = listener; return () => {}; } }, deps);
    // One queue includes tools and lifecycle events so their session clocks agree.
    this.queue = Promise.resolve();
  }

  dispatch(method, params, id, deadlineAt = Infinity) {
    const run = this.queue.then(() => {
      if (Date.now() >= deadlineAt) throw new Error('memo-river request expired while waiting for an earlier operation');
      return this.handle(method, params, id);
    });
    this.queue = run.catch(() => {});
    return run;
  }

  workspace(cwd, { create = false, route = resolveProject(cwd, this.options) } = {}) {
    if (!create && !route.entry && !existsSync(workspacePaths(route.cwd).dbPath)) throw new Error('当前项目暂无记忆桶，首次成功 memo_write 后可用。');
    const ws = route.entry ? acquireBucketRuntime(route.entry, this.config) : acquireWorkspace(route.cwd, this.config);
    if (!this.daemons.has(ws.paths.hash)) {
      const daemon = new WorkspaceDaemon({
        config: this.config, workspace: ws, log: this.log,
        setInterval: (fn, ms) => { const timer = setInterval(fn, ms); timer.unref(); return () => clearInterval(timer); },
        takeDrafts: () => takeDrafts((state) => state.sessionId.startsWith('codex:') && state.cwd === ws.paths.cwd),
      });
      this.daemons.set(ws.paths.hash, daemon);
      daemon.start();
    }
    return ws;
  }

  session(id, cwd) {
    if (typeof id !== 'string' || !id.trim()) throw new Error('sessionId is required');
    const route = resolveProject(cwd, this.options);
    const internalId = `codex:${id}`;
    let record = this.sessions.get(id);
    const path = join(this.options.stateRoot, 'sessions', `${hash(id)}.json`);
    if (!record) {
      const saved = readJson(path, {});
      record = { turn: 0, turnKey: '', step: 0, modelStep: 0, modelRequestId: null, replies: {}, history: [], modelRequests: {}, ...saved.record, cwd: route.cwd, path, id };
      const state = getSession(internalId, route.cwd);
      if (saved.state) Object.assign(state, saved.state, { sessionId: internalId, cwd: route.cwd, inflight: null });
      if (saved.tuning) setTuning(this.config, 'session', saved.tuning, internalId);
      this.sessions.set(id, record);
    }
    if (pathKey(record.cwd) !== pathKey(route.cwd)) throw new Error('sessionId is already bound to another project');
    return { record, state: getSession(internalId, route.cwd), route };
  }

  save(record, state) {
    const { path, ...stored } = record;
    const tuning = tuningSnapshot(this.config, {}, () => []).session[state.sessionId];
    atomicJson(path, { record: stored, state: { ...state, inflight: null }, tuning });
  }

  toolList() {
    return [...this.tools.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: {
        ...tool.parameters,
        properties: { ...tool.parameters.properties,
          ...(MUTATIONS.has(tool.name) ? { operationId: { type: 'string', description: '可选稳定操作标识。连接重试时沿用同一值，复用已完成结果。' } } : {}),
          cwd: { type: 'string', description: '当前 Codex 项目绝对目录，使用 memo-river 上下文提供的 cwd。' },
          sessionId: { type: 'string', description: '当前 Codex 会话标识，使用 memo-river 上下文提供的 sessionId。' } },
        required: [...(tool.parameters.required || []), 'cwd', 'sessionId'],
      },
    }));
  }

  async handle(method, params = {}, id) {
    if (method === 'tools/list') return { tools: this.toolList() };
    if (method === 'tools/call') return this.callTool(params, id);
    if (method === 'hook') return this.hook(params);
    if (method === 'status') return { pid: process.pid, tools: [...this.tools.keys()], sessions: this.sessions.size, buckets: this.daemons.size, source: this.options.source, embed: { apiUrl: this.config.embed.apiUrl, model: this.config.embed.model, dimension: this.config.embed.dimension }, kernel: this.config.native.kernel };
    if (method === 'maintenance') return this.daemons.get(this.workspace(params.cwd).paths.hash).triggerManually();
    throw new Error(`Unknown method ${method}`);
  }

  async callTool({ name, arguments: input = {} }, operationId) {
    const tool = this.tools.get(name);
    if (!tool) throw new Error(`Unknown tool ${name}`);
    const { cwd, sessionId, operationId: explicitOperationId, ...args } = input;
    operationId = explicitOperationId || operationId;
    const { record, state, route } = this.session(sessionId, cwd);
    const journal = join(this.options.stateRoot, 'operations', `${hash(operationId || '')}.json`);
    const fingerprint = hash(JSON.stringify(canonicalJson({ name, input: { ...args, cwd: record.cwd, sessionId } })));
    if (MUTATIONS.has(name)) {
      if (!operationId) throw new Error('Mutation request requires an operation id');
      const previous = readJson(journal);
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new Error('Operation id was reused with different arguments');
        if (previous.status === 'completed') return previous.result;
        throw new Error('Previous operation was interrupted. Inspect the target memory before issuing a new operation.');
      }
      atomicJson(journal, { status: 'started', fingerprint, name, at: Date.now() });
    }
    try {
      const agent = { session: { id: state.sessionId, header: { cwd: record.cwd, delegationDepth: record.agentDepth || 0 }, deriveMessages: () => record.history } };
      const available = route.entry || existsSync(workspacePaths(record.cwd).dbPath);
      let externalBase;
      if (!available && tool.parameters.properties?.folder && typeof args.folder === 'string' && args.folder.trim()) {
        const target = resolveBucket(args.folder.trim());
        if (!target.ok) throw new Error(target.error);
        externalBase = acquireBucketRuntime(target.entry, this.config);
      }
      if (!available && !externalBase && !['memo_write', 'memo_buckets', 'memo_tuning'].includes(name)) {
        const result = { content: [{ type: 'text', text: '【记忆河流】当前项目暂无记忆桶，请先使用 memo_write 沉淀第一篇记忆。' }] };
        if (MUTATIONS.has(name)) atomicJson(journal, { status: 'completed', fingerprint, result, at: Date.now() });
        return result;
      }
      // Bind this call to its already validated route. The next request resolves
      // afresh so worktree changes and newly created child buckets stay visible.
      if (!externalBase && (available || name === 'memo_write')) {
        externalBase = this.workspace(record.cwd, { create: name === 'memo_write', route });
      }
      const before = state.recentWrites.length;
      const base = externalBase || (!available && name === 'memo_buckets' ? { paths: workspacePaths(record.cwd) } : undefined);
      const value = await this.toolContext.run(base, () => tool.execute(args, { agent }));
      if (state.recentWrites.length !== before || state.recentWrites.at(-1)?.at > (record.lastSuccessfulWriteAt || 0)) {
        state.lastDiaryWriteAt = Date.now();
        state.lastDiaryWriteTurn = record.turn;
        state.lastDiaryWriteStep = record.step;
        state.activeMsAnchor = state.activeMs;
        record.lastSuccessfulWriteAt = state.lastDiaryWriteAt;
        state.pendingDraft = null;
      }
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      const result = { content: [{ type: 'text', text }] };
      this.save(record, state);
      if (MUTATIONS.has(name)) atomicJson(journal, { status: 'completed', fingerprint, result, at: Date.now() });
      return result;
    } catch (error) {
      const result = { isError: true, content: [{ type: 'text', text: String(error.message || error) }] };
      if (MUTATIONS.has(name)) atomicJson(journal, { status: 'completed', fingerprint, result, at: Date.now() });
      return result;
    }
  }

  async hook(event) {
    const { record, state, route } = this.session(event.session_id, event.cwd);
    const name = event.hook_event_name;
    record.agentDepth = event.agent_id ? 1 : 0;
    if (name === 'UserPromptSubmit' && !event.turn_id && !event.event_id) {
      throw new Error('UserPromptSubmit requires turn_id or event_id to distinguish repeated prompts');
    }
    const turnKey = event.turn_id || (name === 'UserPromptSubmit' ? event.event_id : record.turnKey || 'session');
    const tail = event.transcript_path && existsSync(event.transcript_path)
      ? readTranscriptTail(event.transcript_path, record.injections || []) : null;
    const transcript = tail?.messages;
    const compactEvent = name === 'PostCompact' || (name === 'SessionStart' && event.source === 'compact');
    const compactRevision = compactEvent
      ? transcript?.findLast((message) => message.source?.plugin === 'compact')?.source.compactionId ||
        (transcript ? `${statSync(event.transcript_path).size}:${statSync(event.transcript_path).mtimeMs}` : event.event_id || '')
      : '';
    const eventKey = `${name}:${turnKey}:${event.tool_use_id || event.request_id || (compactEvent ? compactRevision : event.source)}:${event.attempt_number || 0}`;
    if (record.replies[eventKey]) return record.replies[eventKey];
    if (transcript) {
      record.history = transcript;
      state.lastObservedLogLength = 0;
    }
    let result = {};
    const context = `【memo-river·会话】cwd=${JSON.stringify(record.cwd)} sessionId=${JSON.stringify(record.id)}。调用记忆工具时显式传入这两个值。`;
    if (name === 'UserPromptSubmit') {
      if (record.turnKey !== turnKey) {
        record.turn++;
        record.step = 0;
        record.modelStep = 0;
        record.modelRequestId = null;
        record.turnKey = turnKey;
      }
      record.prompt = String(event.prompt || '');
      if (record.history.at(-1)?.role === 'user' && messageText(record.history.at(-1)).trim() === record.prompt.trim()) record.history.pop();
      const message = { role: 'user', content: record.prompt, source: { kind: 'user' } };
      const pieces = [context];
      if (!route.entry && !existsSync(workspacePaths(record.cwd).dbPath)) {
        pieces.push('【记忆河流】当前项目暂无记忆桶，首次成功写入时创建。');
        record.history.push(message);
      } else {
        pieces.push(...await this.toolContext.run(this.workspace(record.cwd, { route }), () => this.injection(record, state, [message])));
      }
      result = { hookSpecificOutput: { hookEventName: name, additionalContext: pieces.join('\n\n') } };
    } else if (name === 'SessionStart') {
      const pieces = [FIXED_CONTRACT_TEXT, context];
      if (event.source === 'compact' && (route.entry || existsSync(workspacePaths(record.cwd).dbPath))) {
        record.step++;
        pieces.push(...await this.injection(record, state, []));
      }
      result = { hookSpecificOutput: { hookEventName: name, additionalContext: pieces.join('\n\n') } };
    } else if (name === 'PostToolUse') {
      // A large tool result can push all dialogue out of the bounded tail.
      // Only borrow the matching submission for this query. Keep live blocks
      // for dedupe, respect compaction, and never claim a new user message.
      const usePrompt = tail?.truncated && event.turn_id && event.turn_id === record.turnKey &&
        record.prompt?.trim() && transcript.every((m) => m.source.kind === 'memo-river');
      const history = usePrompt
        ? [{ role: 'user', content: record.prompt, source: { kind: 'user' } }, ...transcript]
        : record.history;
      const pieces = route.entry || existsSync(workspacePaths(record.cwd).dbPath) ? await this.injection(record, state, [], history) : [];
      if (pieces.length) result = { hookSpecificOutput: { hookEventName: name, additionalContext: pieces.join('\n\n') } };
    } else if (name === 'Stop') {
      const assistant = event.last_assistant_message;
      if (typeof assistant === 'string' && assistant.trim() && record.history.at(-1)?.content !== assistant) record.history.push({ role: 'assistant', content: assistant, source: { kind: 'model' } });
      const agent = { session: { id: state.sessionId, header: { cwd: record.cwd }, deriveMessages: () => record.history } };
      if (state.pendingDraft?.turn !== record.turn) collectTurnDraft(this.config, { agent, turn: record.turn }, this.log);
      this.save(record, state);
      if (state.pendingDraft && (route.entry || existsSync(workspacePaths(record.cwd).dbPath))) {
        const ws = this.workspace(record.cwd);
        const daemon = this.daemons.get(ws.paths.hash);
        await ws.withDb(async () => daemon.flushDrafts());
        if (this.config.maintenance.enabled) await daemon.runScheduled();
      }
    } else if (name === 'PreModelRequest') {
      if ((!event.kind || event.kind === 'sampling') && record.modelRequestId !== event.request_id) {
        record.modelRequestId = event.request_id;
        record.modelStep = Math.max(record.modelStep + 1, record.step);
      }
      record.modelRequests[`${event.request_id}:${event.attempt_number}`] = Date.now();
    } else if (name === 'PostModelRequest') {
      const requestKey = `${event.request_id}:${event.attempt_number}`;
      const started = record.modelRequests[requestKey];
      if (started) state.activeMs += Date.now() - started;
      delete record.modelRequests[requestKey];
    } else if (name === 'PostCompact') {
      state.lastSelectionKey = null;
      state.lastCompressAt = Date.now();
      state.compressStreak++;
    } else if (name === 'SessionEnd') {
      record.endedAt = Date.now();
    }
    record.history = record.history.slice(-80);
    record.replies[eventKey] = result;
    record.replies = Object.fromEntries(Object.entries(record.replies).slice(-64));
    this.save(record, state);
    if (name === 'SessionEnd') { this.sessions.delete(record.id); dropSession(state.sessionId); dropSessionTuning(state.sessionId); }
    return result;
  }

  async injection(record, state, messages, history = record.history) {
    // Parallel tool completions belong to the same next model step. Retries of
    // one generation also retain that step, matching DSH's pre-step cadence.
    record.step = messages.length ? 1 : Math.max(record.step, record.modelStep + 1);
    const agent = { session: { id: state.sessionId, header: { cwd: record.cwd, delegationDepth: record.agentDepth || 0 }, deriveMessages: () => history } };
    const decision = await this.inject({ agent, turn: record.turn, step: record.step, messages }, async () => ({ kind: 'enter', messages }));
    const added = decision.messages.slice(messages.length);
    const text = added.map(messageText).filter(Boolean);
    record.history.push(...messages, ...added);
    record.injections = [...new Set([...(record.injections || []), state.lastInjectionText].filter(Boolean))].slice(-16);
    return text;
  }

  async close() {
    for (const daemon of this.daemons.values()) daemon.stop();
    await this.queue;
    for (const daemon of this.daemons.values()) await daemon.drain();
    for (const record of this.sessions.values()) this.save(record, peekSession(`codex:${record.id}`));
    releaseAllWorkspaces();
  }
}

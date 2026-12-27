import './isolated-env.mjs';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { ISOLATED_ROOT } from './isolated-env.mjs';

process.env.MEMO_NATIVE_KERNEL = 'reimpl';
process.env.MEMO_CODEX_HOME = join(ISOLATED_ROOT, 'codex');
const { CodexRuntime } = await import('../codex-adapter/runtime.mjs');
const { resolveProject, pathKey } = await import('../codex-adapter/routing.mjs');
const { readTranscript } = await import('../codex-adapter/transcript.mjs');
const { isDialogMessage, liveInjectedKeys, installInjection, messageText } = await import('../lib/injector.js');
const { BLOCK_OPEN, BLOCK_CLOSE } = await import('../lib/render.js');
const { workspacePaths } = await import('../lib/runtime.js');
const { getSession } = await import('../lib/session.js');
const { acquireWorkspace } = await import('../lib/workspace.js');
const { safeRm } = await import('./safe-rm.mjs');
const cwd = join(ISOLATED_ROOT, 'project');
mkdirSync(cwd, { recursive: true });
let runtime = new CodexRuntime();
let passed = 0;
const check = (name, value) => { assert.ok(value, name); passed++; console.log(`PASS ${name}`); };
const text = (result) => result.content?.map((c) => c.text || '').join('\n') || '';
const call = (name, args = {}, sessionId = 'author', id = randomUUID()) => runtime.dispatch('tools/call', { name, arguments: { cwd, sessionId, ...args } }, id);
const hook = (name, sessionId, turn_id, extra = {}) => runtime.dispatch('hook', { cwd, session_id: sessionId, turn_id, hook_event_name: name, ...extra });

try {
  check('all 15 tool schemas retain DSH parameters and require cwd/sessionId', runtime.toolList().length === 15 && runtime.toolList().every((t) => t.inputSchema.required.includes('cwd') && t.inputSchema.required.includes('sessionId')));
  await assert.rejects(runtime.dispatch('status', {}, 'expired', Date.now() - 1), /expired/);
  check('expired queued operations are rejected before execution', true);
  await assert.rejects(runtime.dispatch('hook', { cwd, session_id: 'no-turn', hook_event_name: 'UserPromptSubmit', prompt: '重复输入' }), /requires turn_id/);
  check('ambiguous hook identities fail visibly', true);
  check('empty project recall returns a visible hint', text(await call('memo_recall', { query: '项目历史' })).includes('暂无记忆桶'));
  check('empty project reads do not create a bucket', !existsSync(workspacePaths(cwd).dbPath));
  await hook('UserPromptSubmit', 'empty', 'e1', { prompt: '新项目从这里开始' });
  await hook('Stop', 'empty', 'e1', { last_assistant_message: '尚在讨论项目的第一步。' });
  check('empty project hooks preserve first-write bucket creation', !existsSync(workspacePaths(cwd).dbPath));

  const docs = [
    { title: '本地嵌入接入契约', content: '本地嵌入服务使用 Qwen3 向量，维度为1024。适配器验证维度以后再构建原生索引，确保向量与检索索引一致。触发条件是更换模型，动作是核对维度并重新验收。', tags: ['本地嵌入', '维度契约', '原生索引'] },
    { title: '双库并发写入约定', content: 'SQLite 双库同时使用时要保持原生连接存活。操作跨进程串行执行，写入后刷新内存索引。检测到行数回退时先保留 WAL 证据，再检查连接生命周期。', tags: ['双库契约', '并发协调', '连接生命周期'] },
    { title: '工作树项目桶路由', content: 'Git 工作树通过公共仓库目录定位原项目，同一项目各分支共用现有记忆桶。Windows 路径使用规范路径比较，保留已有 manifest 的原始目录计算桶哈希。', tags: ['工作树路由', '路径规范', '桶映射'] },
    { title: '草稿审批保留证据', content: '阶段性报告先进入候选草稿。批准时复用已有标签并执行质量闸门。确认后的记录进入知识库，丢弃的候选保留处置轨迹，以便追查每篇内容的来源。', tags: ['草稿审批', '质量闸门', '证据保留'] },
  ];
  for (const doc of docs) check(`write ${doc.title}`, text(await call('memo_write', { ...doc, newTagReason: '隔离验收语料首次建立该领域的专用词汇' })).includes('✅ 已写入'));
  const ws = runtime.workspace(cwd);
  check('write produced real 1024-dimensional vectors', ws.store.chunks().every((c) => c.vector?.length === 1024));
  const operation = randomUUID();
  const idempotentArgs = { ...docs[0], title: '并发审批请求身份', content: '请求身份应在服务重连时保持稳定。已经完成的操作返回原结果，进行中发生异常的操作先核对目标内容与结果，再决定后续动作，避免重复新增日记。', newTagReason: '' };
  const first = await call('memo_write', idempotentArgs, 'author', operation);
  const count = ws.store.files().length;
  check('write retry returns its completed result', JSON.stringify(first) === JSON.stringify(await call('memo_write', idempotentArgs, 'author', operation)));
  check('write retry preserves file count', ws.store.files().length === count);
  check('write retry accepts equivalent reordered arguments', JSON.stringify(first) === JSON.stringify(await call('memo_write', Object.fromEntries(Object.entries(idempotentArgs).reverse()), 'author', operation)));
  const interruptedId = randomUUID();
  const interruptedInput = { cwd, sessionId: 'author', ...idempotentArgs };
  const digest = (value) => createHash('sha256').update(value).digest('hex');
  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
    }
    return value;
  }
  writeFileSync(join(process.env.MEMO_CODEX_HOME, 'operations', `${digest(interruptedId)}.json`), JSON.stringify({ status: 'started', fingerprint: digest(JSON.stringify(canonical({ name: 'memo_write', input: interruptedInput }))) }));
  await assert.rejects(call('memo_write', idempotentArgs, 'author', interruptedId), /interrupted/);
  check('interrupted journal prevents an unverified repeated write', ws.store.files().length === count);
  check('full text read works', text(await call('memo_read', { id: 1 })).includes('1024'));
  check('active recall returns the matching diary', text(await call('memo_recall', { query: '本地嵌入 Qwen3 向量维度1024' }, 'reader')).includes('本地嵌入接入契约'));
  check('tag vocabulary works', text(await call('memo_tags')).includes('本地嵌入'));
  check('bucket listing works', text(await call('memo_buckets')).includes('project'));
  check('stats works', text(await call('memo_stats')).includes('语料体检'));
  check('selfcheck works', text(await call('memo_selfcheck')).includes('memo_'));
  check('patrol works', !((await call('memo_patrol')).isError));
  check('tuning works', !((await call('memo_tuning', { action: 'get' })).isError));
  const event = { prompt: '请检查本地嵌入接入契约，Qwen3 向量维度1024如何验证？' };
  const injected = await hook('UserPromptSubmit', 'passive-reader', 'p1', event);
  check('user submit delivers passive recall through additionalContext', injected.hookSpecificOutput.additionalContext.includes('⟨memo-river'));
  check('duplicate hook returns exactly its original response', JSON.stringify(injected) === JSON.stringify(await hook('UserPromptSubmit', 'passive-reader', 'p1', event)));
  check('sessions have independent state', getSession('codex:author').lastDiaryWriteAt !== getSession('codex:passive-reader').lastDiaryWriteAt);
  const originalInjection = getSession('codex:passive-reader').lastInjectionText;
  check('adapted history retains user input before its injected context', runtime.sessions.get('passive-reader').history[0].content === event.prompt && runtime.sessions.get('passive-reader').history[1].source.kind === 'memo-river');
  check('hook preserves the shared renderer output byte for byte', injected.hookSpecificOutput.additionalContext.endsWith(originalInjection));
  check('session contract is the shared DSH fixed text', (await hook('SessionStart', 'passive-reader', 'p1', { source: 'resume' })).hookSpecificOutput.additionalContext.startsWith((await import('../lib/prompt.js')).FIXED_CONTRACT_TEXT));
  await hook('UserPromptSubmit', 'no-transcript', 'nt1', event);
  const nextWithoutTranscript = await hook('UserPromptSubmit', 'no-transcript', 'nt2', { prompt: '继续核对 Qwen3 本地嵌入的维度契约' });
  check('later turns accept structured injection messages when the host omits a transcript', nextWithoutTranscript.hookSpecificOutput.additionalContext.includes('memo-river·会话'));

  // Exercise long-session behavior using actual Codex provenance and compacted rows.
  const lifecycleTranscript = join(ISOLATED_ROOT, 'lifecycle.jsonl');
  const messageRow = (role, content, kinds, provenance) => ({ type: 'response_item', payload: {
    type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text: content }],
    ...(kinds ? { internal_chat_message_metadata_passthrough: { content_item_kinds: kinds,
      content_item_metadata: [{ provenance: { type: provenance || 'harness', hook: kinds.includes('hooks.additional_context') } }] } } : {}),
  } });
  const hookRow = messageRow('developer', `【memo-river·会话】cwd=fixture\n\n${originalInjection}`, ['hooks.additional_context']);
  const realUser = messageRow('user', '本地嵌入 Qwen3 向量维度1024', ['user.text'], 'user');
  const checkpoint = (revision, retained = []) => ({ type: 'compacted', payload: {
    window_id: revision, message: '压缩摘要噪声', replacement_history: [
      realUser.payload,
      messageRow('user', '压缩摘要噪声', ['compaction.summary']).payload,
      ...retained,
    ],
  } });
  const saveTranscript = (rows) => writeFileSync(lifecycleTranscript, rows.map(JSON.stringify).join('\n') + '\n');
  saveTranscript([realUser, hookRow, messageRow('assistant', '回合中刚形成的维度校验结论')]);
  let history = readTranscript(lifecycleTranscript);
  check('hook provenance recovers a complete injection without cached outputs', history.some((m) => m.source.kind === 'memo-river' && m.content === originalInjection));
  saveTranscript([messageRow('user', originalInjection)]);
  check('legacy user-role hook blocks remain available for live deduplication', readTranscript(lifecycleTranscript)[0].source.kind === 'memo-river');
  saveTranscript([realUser, hookRow, messageRow('assistant', '回合中刚形成的维度校验结论')]);
  check('hook memory is excluded from the real conversation query field', history.filter(isDialogMessage).map((m) => m.content).join('|') === '本地嵌入 Qwen3 向量维度1024|回合中刚形成的维度校验结论');
  check('live-context dedupe recognizes the complete shared-renderer block', liveInjectedKeys(history, getSession('codex:passive-reader')).size > 0);
  const futureHook = messageRow('user', '未知上下文生产者的噪声', ['future.instructions']);
  saveTranscript([futureHook, messageRow('user', 'Another language model started to solve this problem and produced a summary of its thinking process.')]);
  check('modern producer messages cannot reenter via the legacy fallback', readTranscript(lifecycleTranscript).length === 0);
  const mixed = messageRow('user', '真实输入', ['user.text', 'environments.environment_context'], 'user');
  mixed.payload.content.push({ type: 'input_text', text: '环境噪声' });
  mixed.payload.internal_chat_message_metadata_passthrough.content_item_metadata.push({ provenance: { type: 'harness' } });
  saveTranscript([mixed]);
  check('mixed-origin messages contribute only their real user text', readTranscript(lifecycleTranscript)[0].content === '真实输入');
  saveTranscript([hookRow, checkpoint('removed')]);
  history = readTranscript(lifecycleTranscript);
  check('compaction rebuilds retained user history and excludes the summary', history.filter(isDialogMessage).map((m) => m.content).join('|') === '本地嵌入 Qwen3 向量维度1024');
  check('compaction removes disappeared blocks from live deduplication', liveInjectedKeys(history, getSession('codex:passive-reader')).size === 0);
  check('compaction identity is stable across transcript rereads', history[0].source.compactionId === readTranscript(lifecycleTranscript)[0].source.compactionId);
  saveTranscript([checkpoint('retained', [hookRow.payload])]);
  history = readTranscript(lifecycleTranscript);
  check('compaction preserves deduplication for blocks retained by the host', liveInjectedKeys(history, getSession('codex:passive-reader')).size > 0);

  // A long run of tool output can evict the entire dialogue from the 2 MiB tail.
  const toolOutput = { type: 'response_item', payload: { type: 'function_call_output', output: 'x'.repeat(2 * 1024 * 1024) } };
  const tailPath = join(ISOLATED_ROOT, 'tool-tail.jsonl');
  const tailHook = async (id, rows, turn = 'long-turn') => {
    writeFileSync(tailPath, rows.map(JSON.stringify).join('\n') + '\n');
    return hook('PostToolUse', 'long-session', turn, { tool_use_id: id, transcript_path: tailPath });
  };
  await hook('UserPromptSubmit', 'long-session', 'long-turn', event);
  const savedInject = runtime.inject;
  let seen;
  runtime.inject = async (payload, next) => {
    seen = { history: payload.agent.session.deriveMessages(), claimed: payload.messages, step: payload.step };
    return next();
  };
  try {
    await hook('PreModelRequest', 'long-session', 'long-turn', { request_id: 'long-run' });
    await tailHook('tools', [realUser, toolOutput, futureHook]);
    check('a tool-only truncated tail uses the same turn prompt as history, never as fresh input',
      seen.history.length === 1 && seen.history[0].content === event.prompt && seen.history[0].source.kind === 'user' &&
      seen.claimed.length === 0 && seen.step > 1 && runtime.sessions.get('long-session').history.length === 0);
    await tailHook('dedupe', [toolOutput, hookRow]);
    check('prompt fallback preserves live injections without querying their text',
      seen.history.filter(isDialogMessage).map(messageText).join('|') === event.prompt && seen.history.at(-1).content === originalInjection);
    await tailHook('stale', [toolOutput, futureHook], 'different-turn');
    check('no fallback from another turn', seen.history.length === 0);
    await tailHook('no-id', [toolOutput, futureHook], null);
    check('an unverified turn cannot borrow a saved prompt', seen.history.length === 0);
    await tailHook('small', [futureHook]);
    check('a complete empty transcript is not mistaken for a clipped tail', seen.history.length === 0);
    const fullWindow = Array(80).fill(hookRow);
    await tailHook('exact-window', fullWindow);
    check('exactly 80 retained messages do not imply truncation',
      seen.history.length === 80 && !seen.history.some(isDialogMessage));
    await tailHook('message-limit', [realUser, ...fullWindow]);
    check('the 80-message limit can evict dialogue even below the byte limit',
      seen.history.length === 81 && seen.history.filter(isDialogMessage).map(messageText).join('|') === event.prompt &&
      runtime.sessions.get('long-session').history.length === 80);
    await tailHook('dialogue', [toolOutput, messageRow('assistant', '保留的真实回答')]);
    check('recent dialogue takes precedence over saved prompt', seen.history.length === 1 && seen.history[0].content === '保留的真实回答');
    await tailHook('no-retained', [toolOutput, { type: 'compacted', payload: { replacement_history: [] } }]);
    check('an explicit empty compaction cannot resurrect the old prompt', seen.history.length === 1 && seen.history[0].source.plugin === 'compact');
  } finally { runtime.inject = savedInject; }
  const longState = getSession('codex:long-session');
  const priorAutoStep = longState.lastAutoStep;
  for (let i = 0; i < runtime.config.inject.autonomousInjectEverySteps; i++) {
    await hook('PreModelRequest', 'long-session', 'long-turn', { request_id: `long-cadence-${i}` });
  }
  await tailHook('cadence', [toolOutput, futureHook]);
  check('a real autonomous recall runs after tool output evicts all dialogue',
    longState.lastAutoStep > priorAutoStep && longState.lastInjectMode === 'autonomous' &&
    longState.lastFallbackReason !== 'empty-query-field' && longState.recallFailureStreak === 0);

  await hook('PreModelRequest', 'passive-reader', 'p1', { request_id: 'generation-1', attempt_number: 1, kind: 'sampling' });
  await hook('PostToolUse', 'passive-reader', 'p1', { tool_use_id: 'parallel-1', transcript_path: lifecycleTranscript });
  const afterFirstTool = runtime.sessions.get('passive-reader').step;
  await hook('PostToolUse', 'passive-reader', 'p1', { tool_use_id: 'parallel-2', transcript_path: lifecycleTranscript });
  check('parallel tool completions share one model step', runtime.sessions.get('passive-reader').step === afterFirstTool);
  check('mid-turn hooks refresh the actual conversation snapshot', runtime.sessions.get('passive-reader').history.some((m) => m.source?.plugin === 'compact'));
  saveTranscript([checkpoint('retained', [hookRow.payload]), messageRow('assistant', '回合中新增的真实结论')]);
  await hook('PostToolUse', 'passive-reader', 'p1', { tool_use_id: 'fresh-snapshot', transcript_path: lifecycleTranscript });
  check('mid-turn recall sees newly produced assistant dialogue', runtime.sessions.get('passive-reader').history.at(-1).content === '回合中新增的真实结论');
  await hook('PreModelRequest', 'passive-reader', 'p1', { request_id: 'generation-1', attempt_number: 2, kind: 'sampling' });
  await hook('PostToolUse', 'passive-reader', 'p1', { tool_use_id: 'retry-tool' });
  check('a model retry preserves the same cadence step', runtime.sessions.get('passive-reader').step === afterFirstTool);
  await hook('PreModelRequest', 'passive-reader', 'p1', { request_id: 'compaction-request', attempt_number: 1, kind: 'foreground_compaction' });
  check('compaction sampling does not advance the dialogue generation clock', runtime.sessions.get('passive-reader').modelRequestId === 'generation-1');
  await hook('PreModelRequest', 'passive-reader', 'p1', { request_id: 'generation-2', attempt_number: 1, kind: 'sampling' });
  await hook('PostToolUse', 'passive-reader', 'p1', { tool_use_id: 'next-generation-tool' });
  check('the next model generation advances cadence exactly once', runtime.sessions.get('passive-reader').step === afterFirstTool + 1);

  const auditsBeforeCompact = getSession('codex:passive-reader').audits.length;
  const compactOutput = await hook('SessionStart', 'passive-reader', 'p1', { source: 'compact', transcript_path: lifecycleTranscript });
  check('compact session-start emits valid context and preserves retained-block audits', compactOutput.hookSpecificOutput.hookEventName === 'SessionStart' && getSession('codex:passive-reader').audits.length >= auditsBeforeCompact);
  check('retained blocks are not repeated by compaction refresh', !compactOutput.hookSpecificOutput.additionalContext.includes(originalInjection));
  saveTranscript([checkpoint('removed-again')]);
  const refreshed = await hook('SessionStart', 'passive-reader', 'p1', { source: 'compact', transcript_path: lifecycleTranscript });
  check('a later compaction in the same turn refreshes removed context', refreshed.hookSpecificOutput.additionalContext.includes(BLOCK_OPEN) && refreshed.hookSpecificOutput.additionalContext.includes(BLOCK_CLOSE));
  check('compaction refresh uses the shared compaction trigger', getSession('codex:passive-reader').lastCompactionId === readTranscript(lifecycleTranscript)[0].source.compactionId);
  check('repeated compact event returns its original context', JSON.stringify(refreshed) === JSON.stringify(await hook('SessionStart', 'passive-reader', 'p1', { source: 'compact', transcript_path: lifecycleTranscript })));

  // Compare the adapter with a direct DSH injection handler from the same frozen snapshot.
  const { Config } = await import('../lib/config.js');
  const frozenConfig = Config({ ...runtime.options.config, inject: { ...runtime.config.inject,
    gate: false, selectionTagCap: 0, selectionExposureCap: 0, selectionRecencyCap: 0,
    overInjectSuppress: false, weakSignalFloorSuppress: false,
  } });
  let dshInject;
  const frozenHistory = [realUser].map((row) => ({ role: 'user', content: row.payload.content[0].text, source: { kind: 'user' } }));
  const claimed = [{ role: 'user', content: event.prompt, source: { kind: 'user' } }];
  installInjection({ on: (name, handler) => { if (name === 'agent/pre-step') dshInject = handler; return () => {}; } },
    { config: frozenConfig, getWorkspace: () => ws, log: () => {} });
  const direct = await dshInject({ agent: { session: { id: 'codex:parity-direct', header: { cwd }, deriveMessages: () => frozenHistory } }, turn: 1, step: 1, messages: claimed }, async () => ({ kind: 'enter', messages: claimed }));
  const oldConfig = runtime.config;
  const oldInject = runtime.inject;
  runtime.config = frozenConfig;
  runtime.inject = dshInject;
  let adapted;
  try {
    const parity = runtime.session('parity-adapter', cwd);
    parity.record.history = [...frozenHistory];
    parity.record.turn = 1;
    adapted = await runtime.injection(parity.record, parity.state, claimed);
  } finally { runtime.config = oldConfig; runtime.inject = oldInject; }
  const directContext = direct.messages.slice(claimed.length).map(messageText).join('\n');
  check('DSH direct handler and Codex adapter produce identical nonempty context with gate disabled, three selection caps zeroed, and over/weak suppression disabled', directContext.includes(BLOCK_OPEN) && directContext === adapted.join('\n'));
  const draftCollector = await import('../lib/lifecycle.js');
  await hook('Stop', 'passive-reader', 'p1', { last_assistant_message: '已核对向量维度，并验证模型切换后的重建流程。'.repeat(25) });
  check('turn stop flushes a draft', readdirSync(ws.paths.pendingDir).some((f) => f.endsWith('.md')));
  const draftCount = readdirSync(ws.paths.pendingDir).filter((f) => f.endsWith('.md')).length;
  await hook('Stop', 'passive-reader', 'p1', { last_assistant_message: 'duplicate' });
  check('duplicate stop preserves draft count', readdirSync(ws.paths.pendingDir).filter((f) => f.endsWith('.md')).length === draftCount);
  check('draft listing works', text(await call('memo_drafts')).includes('草稿'));
  check('approval uses shared quality rules', !((await call('memo_approve', { all: true })).isError));
  check('discard works', !((await call('memo_discard', { all: true })).isError));
  check('draft disposition moves every queued file into an audit directory', readdirSync(ws.paths.pendingDir).filter((f) => f.endsWith('.md')).length === 0 && ['approved', 'rejected'].some((dir) => existsSync(join(ws.paths.root, dir)) && readdirSync(join(ws.paths.root, dir)).some((f) => f.endsWith('.md'))));
  const disposed = runtime.sessions.get('passive-reader');
  draftCollector.collectTurnDraft(runtime.config, { turn: disposed.turn, agent: { session: { id: 'codex:passive-reader', header: { cwd }, deriveMessages: () => disposed.history } } }, () => {});
  await ws.withDb(() => runtime.daemons.get(ws.paths.hash).flushDrafts());
  check('replayed draft collection preserves prior approval or rejection', readdirSync(ws.paths.pendingDir).filter((f) => f.endsWith('.md')).length === 0);
  await call('memo_update', { id: 1, content: '# 本地嵌入接入契约\n更换模型时先实测向量长度为1024，再刷新索引和几何资产。验收应同时核对主动检索及每轮被动召回，记录模型名称和端点，保留测量来源。', tags: docs[0].tags });
  check('update changes full body', text(await call('memo_read', { id: 1 })).includes('保留测量来源'));
  check('supersede works', text(await call('memo_supersede', { old: 1, replacement: 2, reason: '隔离验收明确推翻关系' })).includes('✅'));
  check('supersession was persisted', ws.store.supersessions().has(1));
  const beforeMerge = ws.store.files().length;
  const merge = await call('memo_merge', { sources: [2, 3], keep: 2, content: '# 双库并发写入约定\n跨进程操作使用互斥。工作树映射主仓库，再定位现有桶。连接保持存活，写入更新索引，归档来源记录并保留证据。', tags: docs[1].tags });
  check('merge retires a source with provenance', text(merge).includes('【归档】') && ws.store.files().length === beforeMerge - 1);
  check('shared geometry remains available', Boolean((await ws.engine.ensureArtifact()).assets.geometry.ok));
  const maintenance = await runtime.dispatch('maintenance', { cwd });
  check('maintenance completes asset, health and candidate lifecycle', maintenance.ok && existsSync(ws.paths.healthLogPath));
  check('bucket cadence suppresses a duplicate scheduled maintenance round', await runtime.daemons.get(ws.paths.hash).runScheduled() === null);

  const pendingBefore = readdirSync(ws.paths.pendingDir).filter((f) => f.endsWith('.md')).length;
  await hook('UserPromptSubmit', 'write-skip', 'ws1', { prompt: '记录隔离服务恢复步骤' });
  check('new turn write commits', text(await call('memo_write', { title: '重启后的会话身份恢复', content: '服务启动时读取会话快照和持久请求日志。核对回合身份后恢复调参覆盖，继续已有任务。记录已完成操作的结果可以帮助排查重试来源，异常中断项保留人工核对入口。', tags: docs[3].tags }, 'write-skip')).includes('✅ 已写入'));
  await hook('Stop', 'write-skip', 'ws1', { last_assistant_message: '恢复与日志已验证。'.repeat(50) });
  check('successful write skips duplicate draft collection', readdirSync(ws.paths.pendingDir).filter((f) => f.endsWith('.md')).length === pendingBefore);
  const { collectTurnDraft } = await import('../lib/lifecycle.js');
  collectTurnDraft(runtime.config, { turn: 99, agent: { session: { id: 'codex:source-filter', header: { cwd }, deriveMessages: () => [
    { role: 'user', content: '真实用户任务', source: { kind: 'user' } },
    { role: 'user', content: '系统通知噪声', source: { kind: 'runtime-context' } },
    { role: 'assistant', content: '真实汇报', source: { kind: 'model' } },
  ] } } }, () => {});
  check('draft collector filters injected source kinds', getSession('codex:source-filter').pendingDraft.userText === '真实用户任务');

  const other = join(ISOLATED_ROOT, 'other-project');
  mkdirSync(other);
  check('external bucket fixture writes successfully', text(await call('memo_write', { ...docs[0], title: '外部桶独有嵌入契约', cwd: other, newTagReason: '隔离跨桶验收首次建立专用词汇' }, 'other-author')).includes('✅ 已写入'));
  const otherWs = runtime.workspace(other);
  check('Codex cross-bucket folder reads target the requested corpus', text(await call('memo_recall', { query: '本地嵌入 Qwen3 向量维度1024', folder: otherWs.paths.hash })).includes('外部桶独有嵌入契约'));
  const empty = join(ISOLATED_ROOT, 'empty-cross-reader');
  mkdirSync(empty);
  const externalRead = await call('memo_recall', { query: '本地嵌入 Qwen3 向量维度1024', folder: otherWs.paths.hash, cwd: empty }, 'empty-cross');
  assert.ok(text(externalRead).includes('外部桶独有嵌入契约'), text(externalRead));
  check('empty project can read an explicitly selected external bucket', !existsSync(workspacePaths(empty).dbPath));
  check('empty project can list existing buckets', text(await call('memo_buckets', { cwd: empty }, 'empty-cross')).includes(otherWs.paths.hash) && !existsSync(workspacePaths(empty).dbPath));
  const duplicateRoot = join(process.env.DSH_HOME, 'memo-river', 'abcdef0123456789');
  mkdirSync(duplicateRoot);
  writeFileSync(join(duplicateRoot, 'workspace.json'), JSON.stringify({ cwd, bucket: 'ambiguous-fixture' }));
  writeFileSync(join(duplicateRoot, 'knowledge_base.sqlite'), '');
  assert.throws(() => resolveProject(cwd), /Ambiguous/);
  check('ambiguous existing bucket mappings require an explicit choice', true);
  check('explicit project mapping resolves an ambiguous bucket', resolveProject(cwd, { projectBuckets: { [pathKey(cwd)]: ws.paths.hash } }).entry.hash === ws.paths.hash);
  safeRm(duplicateRoot);
  const alias = join(ISOLATED_ROOT, 'project-alias');
  symlinkSync(cwd, alias, process.platform === 'win32' ? 'junction' : 'dir');
  check('directory aliases reuse the original bucket', resolveProject(alias).entry.hash === ws.paths.hash);

  const transcript = join(ISOLATED_ROOT, 'transcript.jsonl');
  writeFileSync(transcript, [
    { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'system rules' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>time</environment_context>' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '真实项目问题' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '真实回答' }] } },
    { type: 'response_item', payload: { type: 'function_call_output', output: 'tool noise' } },
  ].map(JSON.stringify).join('\n'));
  check('installed Codex transcript format filters injected instructions and tools', readTranscript(transcript).map((m) => m.content).join('|') === '真实项目问题|真实回答');
  await hook('PostCompact', 'compact-reader', 'c1', { transcript_path: transcript });
  writeFileSync(transcript, JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '第二次压缩后的真实任务' }] } }) + '\n');
  await hook('PostCompact', 'compact-reader', 'c1', { transcript_path: transcript });
  check('repeated compaction within one turn refreshes conversation state', runtime.sessions.get('compact-reader').history[0].content === '第二次压缩后的真实任务');
  const repo = join(ISOLATED_ROOT, 'git-project');
  mkdirSync(repo);
  const git = (args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe', windowsHide: true });
  git(['init']); git(['-c', 'user.name=Memo Test', '-c', 'user.email=memo@example.invalid', 'commit', '--allow-empty', '-m', 'fixture']);
  const worktree = join(ISOLATED_ROOT, 'linked-worktree');
  git(['worktree', 'add', '-b', 'fixture', worktree]);
  check('worktree maps to its main project', pathKey(resolveProject(worktree).projectRoot) === pathKey(repo));
  const worktreeWs = acquireWorkspace(worktree, runtime.config);
  check('an existing worktree bucket is reused from the main project', resolveProject(repo).entry.hash === worktreeWs.paths.hash);
  const sub = join(repo, 'workspace', 'tetris');
  const linkedSub = join(worktree, 'workspace', 'tetris');
  const sibling = join(repo, 'workspace', 'tetris-old');
  for (const dir of [sub, linkedSub, sibling]) mkdirSync(join(dir, 'src'), { recursive: true });
  const subWs = acquireWorkspace(sub, runtime.config);
  check('nested workspace uses its own bucket', resolveProject(sub).entry.hash === subWs.paths.hash);
  check('nested descendants share the nearest bucket across worktrees',
    [sub, linkedSub].every((dir) => resolveProject(join(dir, 'src')).entry.hash === subWs.paths.hash));
  check('parent and prefix sibling stay in the root bucket',
    [repo, worktree, sibling].every((dir) => resolveProject(dir).entry.hash === worktreeWs.paths.hash));
  check('explicit project override still takes precedence over a nested bucket',
    resolveProject(sub, { projectBuckets: { [pathKey(repo)]: worktreeWs.paths.hash } }).entry.hash === worktreeWs.paths.hash);
  check('hook and MCP agree on the nested session bucket',
    (await hook('SessionStart', 'nested', 'nested-1', { cwd: linkedSub })).hookSpecificOutput.additionalContext.includes(JSON.stringify(sub)) &&
    text(await call('memo_buckets', { cwd: sub }, 'nested')).includes(subWs.paths.hash));
  if (process.platform === 'win32') check('Windows path case maps to the existing bucket', resolveProject(cwd.toUpperCase()).entry.hash === ws.paths.hash);
  await runtime.queue;
  const savedTurn = getSession('codex:passive-reader').lastTurn;
  await call('memo_tuning', { action: 'set', scope: 'session', writeNudgeEverySteps: 321 }, 'passive-reader');
  await runtime.close();
  runtime = new CodexRuntime();
  runtime.session('passive-reader', cwd);
  check('service reconstruction restores session state', getSession('codex:passive-reader').lastTurn === savedTurn);
  check('service reconstruction restores session tuning', text(await call('memo_tuning', { action: 'get' }, 'passive-reader')).includes('writeNudgeEverySteps = 321（会话覆盖）'));
  console.log(`CODEX ACCEPTANCE ${passed}/${passed} PASS`);
} finally {
  await runtime.queue;
  await runtime.close();
}

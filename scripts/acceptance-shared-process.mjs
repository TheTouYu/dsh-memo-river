import { fork } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

if (process.argv.includes('--worker')) {
  const { settings } = await import('../codex-adapter/config.mjs');
  const { Config } = await import('../lib/config.js');
  const { acquireWorkspace, releaseAllWorkspaces } = await import('../lib/workspace.js');
  const { getSession } = await import('../lib/session.js');
  const { EmbCache } = await import('../lib/emb-cache.js');
  const cacheOptions = { cachePath: join(process.env.MEMO_SHARED_PROJECT, 'parallel-cache.json'), dimension: 16, debounceMs: 60_000 };
  const cache = new EmbCache(cacheOptions);
  const cwd = process.env.MEMO_SHARED_PROJECT;
  const config = Config(settings().config);
  let runtime;
  const tools = new Map();
  if (process.env.MEMO_SHARED_SIDE === 'codex') {
    const { CodexRuntime } = await import('../codex-adapter/runtime.mjs');
    runtime = new CodexRuntime();
  } else {
    const { installTools } = await import('../lib/tools.js');
    installTools({ tools: { register: (tool) => { tools.set(tool.name, tool); return () => {}; } } },
      { config, getWorkspace: (path) => acquireWorkspace(path, config), log: () => {} });
  }
  const ws = () => acquireWorkspace(cwd, config);
  let queue = Promise.resolve();
  process.on('message', (message) => {
    queue = queue.then(async () => {
      try {
        let result;
        if (message.method === 'call') {
          if (runtime) result = await runtime.dispatch('tools/call', { name: message.name, arguments: { ...message.args, cwd, sessionId: 'shared-test' } }, message.id);
          else {
            getSession('dsh-test', cwd);
            const value = await tools.get(message.name).execute(message.args, { agent: { session: { id: 'dsh-test', header: { cwd }, deriveMessages: () => [] } } });
            result = { content: [{ type: 'text', text: String(value) }] };
          }
        } else if (message.method === 'cache-write') {
          for (let i = 0; i < 20; i++) cache.set(`${process.env.MEMO_SHARED_SIDE}-${i}`, Float32Array.from({ length: 16 }, () => i + 1));
          await cache.flushNow();
          result = true;
        } else if (message.method === 'cache-check') {
          const reopened = new EmbCache(cacheOptions);
          result = ['dsh', 'codex'].every((side) => Array.from({ length: 20 }, (_, i) => i).every((i) => reopened.get(`${side}-${i}`)?.every((value) => value === i + 1)));
          reopened.dispose();
        } else if (message.method === 'draft') {
          mkdirSync(ws().paths.pendingDir, { recursive: true });
          writeFileSync(join(ws().paths.pendingDir, 'shared-approval-t8.md'), [
            '# 候选草稿（等确认，未入库）', '', '- 会话：shared-approval',
            '- 回合：8 @ 2026-11-25T12:00:00.000Z', `- 桶：${ws().paths.bucket}`, '',
            '## 本轮用户', '如何检查恢复后的索引？', '', '## 本轮助手',
            '恢复后按语料版本核对索引刷新。执行共享连接的读写探针，同时检查检查点与日志中的持久记录。把最新文章的编号与索引行数一起存档，可以复查每轮验证范围及后续变化。', '',
            '## 建议 Tag（内容判定）', '(待守护预审)', '', '## 相关旧日记', '(无)', '',
          ].join('\n'));
          result = true;
        } else if (message.method === 'snapshot') {
          result = await ws().withDb(async () => {
            await ws().ensureLoaded();
            return { files: ws().store.files().length, chunks: ws().engine.chunkIds.length,
              bodies: ws().store.chunks().map((chunk) => chunk.content), superseded: [...ws().store.supersessions().keys()],
              approved: existsSync(join(ws().paths.root, 'approved')) ? readdirSync(join(ws().paths.root, 'approved')).filter((f) => f.endsWith('.md')).length : 0 };
          });
        } else if (message.method === 'hold') {
          await ws().withDb(async () => {
            process.send({ id: message.id, result: 'locked' });
            await new Promise(() => {});
          });
        } else if (message.method === 'recover') {
          result = await ws().withDb(async () => 'recovered');
        } else if (message.method === 'close') {
          cache.dispose();
          if (runtime) await runtime.close();
          else { await ws().withDb(() => ws().embed.flushCache()); releaseAllWorkspaces(); }
          process.send({ id: message.id, result: true });
          process.disconnect();
          return;
        }
        process.send({ id: message.id, result });
      } catch (error) { process.send({ id: message.id, error: String(error.stack || error) }); }
    });
  });
} else {
  const { ISOLATED_ROOT } = await import('./isolated-env.mjs');
  process.env.MEMO_NATIVE_KERNEL = 'reimpl';
  const cwd = join(ISOLATED_ROOT, 'shared-project');
  mkdirSync(cwd, { recursive: true });
  const children = [];
  const start = (side) => {
    const child = fork(fileURLToPath(import.meta.url), ['--worker'], { silent: true, windowsHide: true,
      env: { ...process.env, MEMO_SHARED_PROJECT: cwd, MEMO_SHARED_SIDE: side, MEMO_CODEX_HOME: join(ISOLATED_ROOT, side) } });
    children.push(child);
    let stderr = '';
    child.stderr.on('data', (data) => { stderr = (stderr + data).slice(-4000); });
    child.stdout.resume();
    const requests = new Map();
    child.on('message', (reply) => {
      const request = requests.get(reply.id);
      if (!request) return;
      requests.delete(reply.id);
      if (reply.error) request.reject(new Error(reply.error));
      else request.resolve(reply.result);
    });
    child.on('exit', (code) => { for (const request of requests.values()) request.reject(new Error(`Worker exited ${code}: ${stderr}`)); });
    const send = (message) => new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => { requests.delete(id); reject(new Error(`Worker timeout ${message.method}: ${stderr}`)); }, 60_000);
      requests.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); } });
      child.send({ ...message, id });
    });
    return { child, send, call: (name, args = {}) => send({ method: 'call', name, args }) };
  };
  let passed = 0;
  const check = (name, value) => { assert.ok(value, name); console.log(`PASS ${name}`); passed++; };
  const body = (result) => result.content.map((part) => part.text).join('\n');
  try {
    const dsh = start('dsh');
    const seed = { title: '跨进程共享连接约定', content: '双端共享项目记忆。写入操作持有跨进程互斥，原生连接保持存活。外部写入后检查语料版本并重新加载索引，避免缓存中的旧索引遗漏新增内容。', tags: ['共享连接', '语料版本', '索引刷新'], newTagReason: '建立隔离并发验收的领域词汇' };
    check('DSH entry point creates seed with real embeddings', body(await dsh.call('memo_write', seed)).includes('✅ 已写入'));
    const codex = start('codex');
    check('Codex sees DSH initial write', (await codex.send({ method: 'snapshot' })).files === 1);
    const results = await Promise.all([
      dsh.call('memo_write', { ...seed, title: '异常退出持锁恢复', content: '进程异常退出后锁心跳会停止。等待过期后由存活端重新取得互斥，再核对知识库行数与持久日志，验证先前成功提交的文章继续存在。' }),
      codex.call('memo_write', { ...seed, title: '工具重试请求身份', content: '工具重试沿用同一操作标识。已完成的请求回放持久结果。中断状态先核对目标文章再恢复，防止连接断开以后重复写入同一篇经验。' }),
    ]);
    check('concurrent DSH and Codex writes both commit', results.every((result) => body(result).includes('✅ 已写入')));
    const snapshots = await Promise.all([dsh.send({ method: 'snapshot' }), codex.send({ method: 'snapshot' })]);
    check('both loaded indexes refresh external additions', snapshots.every((snapshot) => snapshot.files === 3 && snapshot.chunks === 3));
    const updates = await Promise.all([
      dsh.call('memo_update', { id: 1, content: '# 跨进程共享连接约定\nDSH 更新版本。跨进程互斥覆盖完整更新过程，嵌入、索引与磁盘日记共同指向本次内容。另一端读取语料版本以后刷新内存索引。', tags: seed.tags }),
      codex.call('memo_update', { id: 1, content: '# 跨进程共享连接约定\nCodex 更新版本。完整更新在共享锁内执行，原生连接保持存活。后获得互斥的写入成为最终版本，双方读取同一份文章正文。', tags: seed.tags }),
    ]);
    check('same-entry updates both complete', updates.every((result) => body(result).includes('✅')));
    const final = await Promise.all([dsh.send({ method: 'snapshot' }), codex.send({ method: 'snapshot' })]);
    check('both processes agree on the final full body', JSON.stringify(final[0].bodies) === JSON.stringify(final[1].bodies) && final[0].files === 3);
    check('Codex supersession commits', body(await codex.call('memo_supersede', { old: 1, replacement: 2, reason: '并发验收的明确替代关系' })).includes('✅'));
    check('DSH sees external supersession', (await dsh.send({ method: 'snapshot' })).superseded.includes(1));
    await Promise.all([dsh.send({ method: 'cache-write' }), codex.send({ method: 'cache-write' })]);
    check('concurrent binary cache appends preserve every peer vector', await codex.send({ method: 'cache-check' }));
    await Promise.all([
      dsh.call('memo_merge', { sources: [2, 3], keep: 2, content: '# 共享恢复检查\n异常退出以后检查语料版本，确认原生索引刷新，保留持久请求日志和回卷证据。共享连接保持存活，整段写入经过互斥。', tags: seed.tags }),
      codex.call('memo_merge', { sources: [2, 3], keep: 2, content: '# 共享恢复检查\n并发合并候选采用同一桶互斥。完成后核对文章正文与归档记录，并通过另一端检查索引加载及语料版本，保证重试可以追溯。', tags: seed.tags }),
    ]);
    const merged = await Promise.all([dsh.send({ method: 'snapshot' }), codex.send({ method: 'snapshot' })]);
    check('concurrent merges leave one consistent archived source', merged.every((s) => s.files === 2) && JSON.stringify(merged[0].bodies) === JSON.stringify(merged[1].bodies));
    await codex.send({ method: 'draft' });
    await Promise.all([dsh.call('memo_approve', { ids: ['shared-approval-t8'] }), codex.call('memo_approve', { ids: ['shared-approval-t8'] })]);
    const approved = await codex.send({ method: 'snapshot' });
    check('concurrent approvals create one diary and one audit file', approved.files === 3 && approved.approved === 1);
    await dsh.send({ method: 'hold' });
    const exited = new Promise((resolve) => dsh.child.once('exit', resolve));
    dsh.child.kill();
    await exited;
    check('killed lock owner recovers within retry window', await codex.send({ method: 'recover' }) === 'recovered');
    check('committed corpus survives peer termination', (await codex.send({ method: 'snapshot' })).files === 3);
    await codex.send({ method: 'close' });
    const restarted = start('dsh');
    check('restarted DSH reloads all committed entries', (await restarted.send({ method: 'snapshot' })).files === 3);
    await restarted.send({ method: 'close' });
    console.log(`SHARED PROCESS ${passed}/${passed} PASS`);
  } finally { for (const child of children) if (child.connected) child.kill(); }
}

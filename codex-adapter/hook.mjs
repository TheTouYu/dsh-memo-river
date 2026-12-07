import { rpc } from './ipc.mjs';

let input = '';
try {
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 8 * 1024 * 1024) throw new Error('Hook input exceeds 8 MB');
  }
  const event = JSON.parse(input);
  const result = await rpc('hook', event, { timeout: 22_000 });
  process.stdout.write(JSON.stringify(result) + '\n');
} catch (error) {
  console.error(`[memo-river] ${String(error.message || error)}`);
  let name;
  try { name = JSON.parse(input).hook_event_name; } catch { /* Invalid hook payload. */ }
  const result = ['UserPromptSubmit', 'SessionStart', 'PostToolUse'].includes(name)
    ? { hookSpecificOutput: { hookEventName: name, additionalContext: '【记忆河流】本次记忆接入未生效，请使用主动记忆工具核查。诊断信息见 memo-river/service.log。' } }
    : {};
  process.stdout.write(JSON.stringify(result) + '\n');
}

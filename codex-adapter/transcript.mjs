import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { BLOCK_OPEN, BLOCK_CLOSE } from '../lib/render.js';

const INSTRUCTION_PREFIX = /^\s*(?:<(?:environment_context|user_instructions|turn_aborted|skills_instructions|skill|subagent_notification)\b|# AGENTS\.md instructions|⟨memo-river|【memo-river·会话】|<hook|Another language model started to solve this problem)/;

function appendMessage(messages, item, knownInjections) {
  if (item?.type !== 'message') return;
  const metadata = item.internal_chat_message_metadata_passthrough;
  const parts = Array.isArray(item.content) ? item.content : [];
  const textParts = parts.filter((part) => ['input_text', 'output_text'].includes(part.type) && typeof part.text === 'string');
  const isHook = metadata?.content_item_kinds?.includes('hooks.additional_context') ||
    metadata?.content_item_metadata?.some((entry) => entry?.provenance?.hook === true);
  const text = textParts.map((part) => part.text).join('\n');
  const legacyHook = !metadata && (item.role === 'developer' ||
    (item.role === 'user' && INSTRUCTION_PREFIX.test(text) && text.includes(BLOCK_OPEN)));
  if (isHook || legacyHook) {
    // Recover complete blocks independently of the bounded list of prior outputs.
    // These rows participate in live-context deduplication, never in the query.
    let offset = 0;
    while ((offset = text.indexOf(BLOCK_OPEN, offset)) >= 0) {
      const end = text.indexOf(BLOCK_CLOSE, offset);
      if (end < 0) break;
      const content = text.slice(offset, end + BLOCK_CLOSE.length);
      messages.push({ role: 'user', content, source: { kind: 'memo-river', plugin: 'memo-river' } });
      offset = end + BLOCK_CLOSE.length;
    }
    return;
  }
  if (item.role === 'assistant' && text.trim()) {
    messages.push({ role: 'assistant', content: text, source: { kind: 'model' } });
    return;
  }
  if (item.role !== 'user') return;
  const hasOrigins = Array.isArray(metadata?.content_item_kinds) || Array.isArray(metadata?.content_item_metadata);
  const content = parts.filter((part, index) => {
    if (!['input_text', 'output_text'].includes(part.type) || typeof part.text !== 'string') return false;
    if (!hasOrigins) return !INSTRUCTION_PREFIX.test(part.text) && !knownInjections.some((injection) => injection && part.text.includes(injection));
    return metadata.content_item_kinds?.[index] === 'user.text' || metadata.content_item_metadata?.[index]?.provenance?.type === 'user';
  }).map((part) => part.text).join('\n');
  if (content.trim()) messages.push({ role: 'user', content, source: { kind: 'user' } });
}

/** Read a bounded tail and accept only Codex's actual user/assistant message events. */
export function readTranscript(path, knownInjections = []) {
  return readTranscriptTail(path, knownInjections).messages;
}

export function readTranscriptTail(path, knownInjections = []) {
  if (!path || !existsSync(path)) return { messages: [], truncated: false };
  const fd = openSync(path, 'r');
  let text, start;
  try {
    const size = statSync(path).size;
    start = Math.max(0, size - 2 * 1024 * 1024);
    const buffer = Buffer.alloc(size - start);
    const count = readSync(fd, buffer, 0, buffer.length, start);
    text = buffer.subarray(0, count).toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
  } finally { closeSync(fd); }
  const messages = [];
  const legacy = [];
  let modern = false;
  for (const line of text.split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const p = row.payload;
    if (['compaction', 'compacted'].includes(row.type) || p?.type === 'context_compacted') {
      messages.length = 0;
      legacy.length = 0;
      modern = true;
      const compactionId = createHash('sha256').update(line).digest('hex');
      messages.push({ role: 'user', content: '', source: { kind: 'compact-checkpoint', plugin: 'compact', compactionId } });
      for (const item of p?.replacement_history || []) appendMessage(messages, item, knownInjections);
      continue;
    }
    if (row.type === 'response_item' && p?.type === 'message') {
      modern = true;
      appendMessage(messages, p, knownInjections);
      continue;
    }
    if (row.type !== 'event_msg') continue;
    if (p?.type === 'user_message' && typeof p.message === 'string') {
      if (!INSTRUCTION_PREFIX.test(p.message)) legacy.push({ role: 'user', content: p.message, source: { kind: 'user' } });
    }
    if (p?.type === 'agent_message' && typeof p.message === 'string') {
      legacy.push({ role: 'assistant', content: p.message, source: { kind: 'model' } });
    }
  }
  const history = modern ? messages : legacy;
  return { messages: history.slice(-80), truncated: start > 0 || history.length > 80 };
}

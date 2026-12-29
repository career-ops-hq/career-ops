import { mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { cleanMessages, conversationTitle, MAX_CHAT_BYTES } from './assistant-history.mjs';
import { tryAcquireDirLockSync, releaseOrWarn } from './core/dir-lock.mjs';

export class ChatError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
function chatPath(root, id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)) throw new ChatError('Invalid conversation id');
  return join(root, '.career-ops-web', 'chats', `${id}.json`);
}
export function readChat(root, id) {
  const file = chatPath(root, id);
  let raw;
  try { raw = readFileSync(file, 'utf8'); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  try {
    const chat = JSON.parse(raw);
    if (chat.id !== id || chat.version !== 1 || !Number.isSafeInteger(chat.revision) || chat.revision < 1 || typeof chat.title !== 'string' || typeof chat.updatedAt !== 'string') throw new Error('Invalid document');
    return { ...chat, messages: cleanMessages(chat.messages) };
  } catch { throw new ChatError(`Conversation ${id} is damaged; its file was not changed`, 409); }
}
export function listChats(root) {
  let files;
  try { files = readdirSync(join(root, '.career-ops-web', 'chats')); }
  catch (err) { if (err.code === 'ENOENT') return { chats: [], errors: [] }; throw err; }
  const chats = [], errors = [];
  for (const file of files.filter(f => /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/.test(f))) {
    const id = file.slice(0, -5);
    try {
      const chat = readChat(root, id);
      if (chat) {
        const { messages, ...summary } = chat;
        chats.push(summary);
      }
    } catch (err) {
      // Isolate damaged documents, but do not disguise filesystem failures.
      if (!(err instanceof ChatError)) throw err;
      errors.push({ id, error: err.message });
    }
  }
  return { chats: chats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), errors };
}
// A chat's lock is the shared directory-lock protocol (core/dir-lock.mjs), at
// `<id>.json.lock`. It was an O_EXCL lock FILE at that path with no stale
// recovery, so a server killed mid-save left a file that answered "busy" to
// every later save of that conversation, for ever (#5358). Now a holder whose
// pid is gone is reclaimed on the next save, and a leftover file from the old
// version is read as an ownerless lock, which the protocol reclaims once it is
// older than CHAT_LOCK_STALE_MS. A save takes milliseconds, so anything that old
// was abandoned.
//
// Non-waiting on purpose: the route answers contention with a 409 and the
// client retries, so one attempt (plus the in-line reclaim) is the whole job.
const CHAT_LOCK_STALE_MS = 30_000;
function withLock(root, id, operation) {
  const file = chatPath(root, id);
  mkdirSync(join(root, '.career-ops-web', 'chats'), { recursive: true });
  const lock = tryAcquireDirLockSync(`${file}.lock`, { staleMs: CHAT_LOCK_STALE_MS });
  if (!lock) throw new ChatError('Conversation is busy; retry saving', 409);
  try { return operation(file); }
  finally { releaseOrWarn(lock); }
}
export function saveChat(root, id, input) {
  if (!input || !Number.isSafeInteger(input.revision) || input.revision < 0) throw new ChatError('Conversation revision required');
  let messages;
  try { messages = cleanMessages(input.messages); } catch (err) { throw new ChatError(err.message); }
  if (!messages.some(m => m.role === 'user')) throw new ChatError('Empty conversations are not saved');
  if (input.title !== undefined && (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 100)) throw new ChatError('Title must contain 1–100 characters');
  if (Buffer.byteLength(JSON.stringify(messages)) > MAX_CHAT_BYTES) throw new ChatError('Conversation is too large to save', 413);
  if (input.writer !== undefined && (typeof input.writer !== 'string' || !/^[\w-]{1,64}$/.test(input.writer))) throw new ChatError('Invalid writer');
  if (input.seq !== undefined && (!Number.isSafeInteger(input.seq) || input.seq < 1)) throw new ChatError('Invalid save sequence');
  if (input.writer !== undefined && input.seq === undefined) throw new ChatError('Save sequence required with writer');
  return withLock(root, id, file => {
    try { readFileSync(`${file}.deleted`); throw new ChatError('Conversation was deleted; start a new conversation', 409); }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
    const prior = readChat(root, id);
    // A page saves one request at a time, so a newer revision stamped with its
    // own writer id is a save whose response it never got (sleep, dropped
    // connection), not another tab: its current messages supersede it (#6381).
    // Only a later save does: a delayed earlier request must not undo its retry.
    const ownLostSave = input.writer && prior?.writer === input.writer && input.seq > (prior.seq ?? 0);
    // Not a no-op when it is: its seq must be stored, or a delayed earlier save would still pass.
    if (input.revision === 0 && prior && !ownLostSave && JSON.stringify(prior.messages) === JSON.stringify(messages) && (!input.title || input.title.trim() === prior.title)) return prior;
    if ((prior?.revision ?? 0) !== input.revision && !ownLostSave) throw new ChatError('Conversation changed in another tab. Reload before editing; your unsaved text is still visible.', 409);
    const chat = { version: 1, id, revision: (prior?.revision ?? 0) + 1, title: input.title?.trim() || prior?.title || conversationTitle(messages), updatedAt: new Date().toISOString(), ...(input.writer ? { writer: input.writer, seq: input.seq } : {}), messages };
    const temp = `${file}.${randomUUID()}.tmp`;
    try { writeFileSync(temp, JSON.stringify(chat), { mode: 0o600, flag: 'wx' }); renameSync(temp, file); }
    finally { try { unlinkSync(temp); } catch (err) { if (err.code !== 'ENOENT') console.error('chat temp cleanup failed', err); } }
    return chat;
  });
}
export function deleteChat(root, id, revision) {
  return withLock(root, id, file => {
    const prior = readChat(root, id);
    if (!prior) return;
    if (prior.revision !== revision) throw new ChatError('Conversation changed in another tab; reload before deleting', 409);
    // Fence even an original revision-0 PUT delayed until after deletion. The
    // tombstone contains no conversation data and must outlive pending requests.
    try { writeFileSync(`${file}.deleted`, '', { mode: 0o600, flag: 'wx' }); }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
    unlinkSync(file);
  });
}

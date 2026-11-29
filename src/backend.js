import { createClient } from '@supabase/supabase-js';

// Configured via .env.local (see .env.example). Without these the app runs in
// local-only mode: everything works, nothing is synced, and the account UI is hidden.
const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

export const supabase = url && key
  ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } })
  : null;

export const backendEnabled = Boolean(supabase);

let currentUser = null;
export const getUser = () => currentUser;

/** Calls `cb(user|null)` now and on every auth change. */
export function watchAuth(cb) {
  if (!supabase) { cb(null); return () => {}; }
  let first = true;
  const { data } = supabase.auth.onAuthStateChange((_event, session) => {
    const next = session?.user ?? null;
    // token refreshes re-fire this callback for the same user: only react to real changes
    if (!first && next?.id === currentUser?.id) { currentUser = next; return; }
    first = false;
    currentUser = next;
    // defer so we never call Supabase from inside the auth callback
    setTimeout(() => cb(currentUser), 0);
  });
  return () => data.subscription.unsubscribe();
}

export async function sendMagicLink(email) {
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: window.location.origin + window.location.pathname },
  });
  if (error) throw error;
}

export async function signOut() {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

function must({ data, error }) {
  if (error) throw error;
  return data;
}

// ---------- interview chat ----------
export async function loadChat(roleId) {
  const rows = must(await supabase
    .from('chat_messages')
    .select('author, content, sources, created_at')
    .eq('role_id', roleId)
    .order('created_at', { ascending: true })
    .limit(500));
  return rows.map((r) => ({ role: r.author, text: r.content, sources: r.sources || undefined }));
}

export async function saveMessages(roleId, messages) {
  if (!messages.length) return;
  must(await supabase.from('chat_messages').insert(
    messages.map((m) => ({ role_id: roleId, author: m.role, content: m.text, sources: m.sources ?? null })),
  ));
}

export async function clearChat(roleId) {
  must(await supabase.from('chat_messages').delete().eq('role_id', roleId));
}

// ---------- quiz attempts ----------
export async function saveAttempt(a) {
  const row = must(await supabase.from('quiz_attempts').insert({
    role_id: a.roleId,
    difficulty: a.difficulty,
    focus: a.focus || null,
    score: a.score,
    total: a.total,
    duration_ms: Math.round(a.durationMs),
    questions: a.questions,
    answers: a.answers,
  }).select('id').single());
  return row.id;
}

export async function saveAnalysis(id, analysis) {
  must(await supabase.from('quiz_attempts').update({ analysis }).eq('id', id));
}

export async function listAttempts(roleId, limit = 6) {
  return must(await supabase
    .from('quiz_attempts')
    .select('id, difficulty, score, total, created_at')
    .eq('role_id', roleId)
    .order('created_at', { ascending: false })
    .limit(limit));
}

export async function getAttempt(id) {
  return must(await supabase.from('quiz_attempts').select('*').eq('id', id).single());
}

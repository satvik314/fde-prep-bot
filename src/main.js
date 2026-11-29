import './style.css';
import { GoogleGenAI } from '@google/genai';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { ROLES } from './roles.js';
import { Quiz, newQuizState } from './quiz.js';
import * as backend from './backend.js';

const DEFAULT_MODEL = 'gemini-3.8-flash';
const LS = { key: 'prep.apiKey', model: 'prep.model', search: 'prep.search', role: 'prep.role', theme: 'prep.theme' };

marked.setOptions({ breaks: true, gfm: true });

// ---------- storage (wrapped: private windows can throw) ----------
const store = {
  get(k, fallback = null) {
    try { const v = localStorage.getItem(k); return v ?? fallback; } catch { return fallback; }
  },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};

const settings = {
  apiKey: store.get(LS.key, ''),
  model: store.get(LS.model, DEFAULT_MODEL),
  search: store.get(LS.search, 'false') === 'true',
};

// ---------- dom ----------
const $ = (id) => document.getElementById(id);
const els = {
  roles: $('roles'), messages: $('messages'), starters: $('starters'),
  composer: $('composer'), input: $('input'), sendBtn: $('sendBtn'),
  chatTitle: $('chatTitle'), chatKicker: $('chatKicker'),
  statusPill: $('statusPill'), statusText: $('statusText'), resetBtn: $('resetBtn'),
  searchChip: $('searchChip'),
  settingsBtn: $('settingsBtn'), drawer: $('drawer'), scrim: $('scrim'), closeDrawer: $('closeDrawer'),
  keyInput: $('keyInput'), toggleKey: $('toggleKey'), modelInput: $('modelInput'),
  searchSwitch: $('searchSwitch'), saveSettings: $('saveSettings'), clearKey: $('clearKey'),
  gate: $('gate'), gateForm: $('gateForm'), gateKey: $('gateKey'),
  quiz: $('quiz'), themeBtn: $('themeBtn'), toast: $('toast'),
  accountBtn: $('accountBtn'), account: $('account'), accountOut: $('accountOut'), accountIn: $('accountIn'),
  loginForm: $('loginForm'), loginEmail: $('loginEmail'), loginMsg: $('loginMsg'),
  accountEmail: $('accountEmail'), avatar: $('avatar'), signOutBtn: $('signOutBtn'),
  tabs: document.querySelectorAll('.mode-tabs [data-mode]'),
};

// ---------- per-role sessions ----------
// Each role keeps its own history, its own DOM thread, and its own Gemini chat.
const sessions = Object.fromEntries(
  ROLES.map((r) => {
    const thread = document.createElement('div');
    thread.className = 'thread';
    thread.dataset.role = r.id;
    return [r.id, { history: [], chat: null, busy: false, thread, mode: 'chat', quiz: newQuizState() }];
  }),
);
Object.values(sessions).forEach((s) => els.messages.appendChild(s.thread));

let activeId = ROLES.some((r) => r.id === store.get(LS.role)) ? store.get(LS.role) : ROLES[0].id;
const activeRole = () => ROLES.find((r) => r.id === activeId);

// ---------- gemini ----------
let ai = null;
function getClient() {
  if (!settings.apiKey) return null;
  if (!ai || ai._key !== settings.apiKey) {
    ai = new GoogleGenAI({ apiKey: settings.apiKey });
    ai._key = settings.apiKey;
  }
  return ai;
}

function buildChat(role, session) {
  const client = getClient();
  if (!client) return null;
  const config = { systemInstruction: role.system, temperature: 0.8 };
  if (settings.search) config.tools = [{ googleSearch: {} }];
  return client.chats.create({
    model: settings.model || DEFAULT_MODEL,
    config,
    history: session.history
      .filter((m) => m.text)
      .map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
  });
}

// Settings changed → rebuild every chat lazily on next send (history is preserved).
function invalidateChats() {
  Object.values(sessions).forEach((s) => { s.chat = null; });
}

// ---------- role keys ----------
function renderRoleKeys() {
  els.roles.innerHTML = '';
  ROLES.forEach((r) => {
    const key = document.createElement('button');
    key.className = 'role-key';
    key.type = 'button';
    key.dataset.role = r.id;
    key.style.setProperty('--key', r.accent);
    key.style.setProperty('--key-ink-light', r.ink);
    key.setAttribute('aria-pressed', String(r.id === activeId));
    key.innerHTML = `
      <span class="key-led"></span>
      <span class="key-code">JOB ${r.code}</span>
      <span class="key-title">${r.short}</span>
      <span class="key-tag">${r.tagline}</span>`;
    key.addEventListener('click', () => switchRole(r.id));
    els.roles.appendChild(key);
  });
}

function switchRole(id) {
  if (id === activeId) { clack(0.5); return; }
  clack();
  activeId = id;
  store.set(LS.role, id);
  applyRole();
}

function applyRole() {
  const role = activeRole();
  document.body.dataset.role = role.id;
  document.documentElement.style.setProperty('--accent', role.accent);
  document.documentElement.style.setProperty('--role-ink', role.ink);
  els.roles.querySelectorAll('.role-key').forEach((k) => {
    k.setAttribute('aria-pressed', String(k.dataset.role === role.id));
  });
  els.chatTitle.textContent = role.title;
  els.chatKicker.textContent = `ROLE ${role.code} · INTERVIEW ROOM`;
  Object.entries(sessions).forEach(([rid, s]) => { s.thread.hidden = rid !== role.id; });
  // replay the subtle background sweep
  document.body.classList.remove('role-shift');
  void document.body.offsetWidth;
  document.body.classList.add('role-shift');
  renderStarters();
  ensureWelcome();
  syncBusy();
  applyMode();
}

// ---------- interview / quiz mode ----------
function setMode(mode) {
  sessions[activeId].mode = mode;
  applyMode();
}

function applyMode() {
  const mode = sessions[activeId].mode;
  const quizOn = mode === 'quiz';
  els.tabs.forEach((t) => t.setAttribute('aria-selected', String(t.dataset.mode === mode)));
  els.messages.hidden = quizOn;
  els.composer.hidden = quizOn;
  els.resetBtn.hidden = quizOn;
  els.quiz.hidden = !quizOn;
  if (quizOn) {
    els.starters.hidden = true;
    quiz.render();
    els.quiz.scrollTop = 0;
  } else {
    renderStarters();
    scrollToBottom(true);
    els.input.focus({ preventScroll: true });
  }
}

els.tabs.forEach((t) => t.addEventListener('click', () => setMode(t.dataset.mode)));

const quiz = new Quiz({
  root: els.quiz,
  getClient: () => getClient(),
  getModel: () => settings.model || DEFAULT_MODEL,
  getRole: () => activeRole(),
  getState: () => sessions[activeId].quiz,
  renderMd: (t) => renderMd(t),
  escapeHtml: (t) => escapeHtml(String(t ?? '')),
  friendlyError: (e) => friendlyError(e).replace(/[*`]/g, '').replace(/⚙ /g, ''),
  needKey: () => openGate(),
  onExit: () => setMode('chat'),
  onPractice: (text) => { setMode('chat'); send(text); },
  scrollTop: () => { els.quiz.scrollTop = 0; },
  getScroll: () => els.quiz.scrollTop,
  setScroll: (y) => { els.quiz.scrollTop = y; },
  backend: {
    enabled: backend.backendEnabled,
    signedIn: () => Boolean(backend.getUser()),
    signIn: () => openDrawer('account'),
    saveAttempt: (a) => backend.saveAttempt(a),
    saveAnalysis: (id, text) => backend.saveAnalysis(id, text),
    listAttempts: (roleId) => backend.listAttempts(roleId),
    getAttempt: (id) => backend.getAttempt(id),
    onError: (msg, e) => toast(`${msg}: ${e.message}`, true),
  },
});

document.addEventListener('keydown', (e) => {
  if (sessions[activeId].mode !== 'quiz' || e.metaKey || e.ctrlKey || e.altKey) return;
  if (!els.gate.hidden || els.drawer.classList.contains('open')) return;
  if (e.target.closest?.('input, textarea, [contenteditable]')) return;
  quiz.handleKey(e);
});

// ---------- light / dark theme ----------
function systemTheme() {
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  els.themeBtn.setAttribute('aria-label', theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode');
  els.themeBtn.title = els.themeBtn.getAttribute('aria-label');
}
els.themeBtn.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  store.set(LS.theme, next);
  clack(0.4);
  applyTheme(next);
});
applyTheme(store.get(LS.theme) || systemTheme());

// ---------- mechanical click (tiny WebAudio thunk) ----------
let audioCtx;
function clack(vol = 1) {
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    const t = audioCtx.currentTime;
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.type = 'square';
    o.frequency.setValueAtTime(180, t);
    o.frequency.exponentialRampToValueAtTime(60, t + 0.06);
    g.gain.setValueAtTime(0.06 * vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
    o.connect(g).connect(audioCtx.destination);
    o.start(t); o.stop(t + 0.09);
  } catch {}
}

// ---------- messages ----------
function ensureWelcome() {
  const s = sessions[activeId];
  if (s.thread.childElementCount) return;
  const role = activeRole();
  const el = document.createElement('div');
  el.className = 'welcome';
  el.innerHTML = `
    <div class="welcome-code">JOB ${role.code}</div>
    <h2>${role.title}</h2>
    <p>Your interviewer is ready. Start a mock interview, ask for a case, or turn on <b>Search</b> to pull the latest openings and what companies are asking for.</p>
    <ul>
      <li>Type <code>hint</code> for a nudge</li>
      <li>Type <code>model answer</code> to see a strong answer</li>
      <li>Type <code>end interview</code> for your scorecard</li>
    </ul>
    <button type="button" class="welcome-quiz">Or take a quick quiz on ${role.short} →</button>`;
  el.querySelector('.welcome-quiz').addEventListener('click', () => setMode('quiz'));
  s.thread.appendChild(el);
}

function renderStarters() {
  const role = activeRole();
  const s = sessions[activeId];
  const show = !s.history.length && s.mode !== 'quiz';
  els.starters.hidden = !show;
  els.starters.innerHTML = '';
  if (!show) return;
  role.starters.forEach((text) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'starter';
    b.textContent = text;
    b.addEventListener('click', () => {
      const wantsSearch = /^search:/i.test(text);
      if (wantsSearch && !settings.search) setSearch(true);
      send(text.replace(/^search:\s*/i, ''));
    });
    els.starters.appendChild(b);
  });
}

function addBubble(session, who, html = '') {
  const welcome = session.thread.querySelector('.welcome');
  if (welcome) welcome.remove();
  const row = document.createElement('div');
  row.className = `msg ${who}`;
  const label = who === 'user' ? 'YOU' : 'INTERVIEWER';
  row.innerHTML = `<div class="msg-label">${label}</div><div class="bubble">${html}</div>`;
  session.thread.appendChild(row);
  return row;
}

const renderMd = (text) => DOMPurify.sanitize(marked.parse(text || ''), { ADD_ATTR: ['target'] });

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderSources(row, sources, queries) {
  row.querySelector('.sources')?.remove();
  if (!sources?.length && !queries?.length) return;
  const box = document.createElement('div');
  box.className = 'sources';
  const q = queries?.length
    ? `<div class="sources-q">Searched: ${queries.map((x) => `<span>${escapeHtml(x)}</span>`).join('')}</div>`
    : '';
  const links = (sources || [])
    .map((s, i) => `<a href="${encodeURI(s.uri)}" target="_blank" rel="noopener">${i + 1}. ${escapeHtml(s.title || new URL(s.uri).hostname)}</a>`)
    .join('');
  box.innerHTML = `${q}${links ? `<div class="sources-links">${links}</div>` : ''}`;
  row.appendChild(box);
}

function scrollToBottom(force = false) {
  const m = els.messages;
  const near = m.scrollHeight - m.scrollTop - m.clientHeight < 160;
  if (force || near) m.scrollTop = m.scrollHeight;
}

// ---------- send ----------
async function send(raw) {
  const text = raw.trim();
  if (!text) return;
  if (!settings.apiKey) { openGate(); return; }

  const role = activeRole();
  const s = sessions[role.id];
  if (s.busy) return;

  s.history.push({ role: 'user', text });
  addBubble(s, 'user', escapeHtml(text).replace(/\n/g, '<br>'));
  els.input.value = '';
  autosize();
  renderStarters();

  const row = addBubble(s, 'model', '<span class="typing"><i></i><i></i><i></i></span>');
  const bubble = row.querySelector('.bubble');
  scrollToBottom(true);

  s.busy = true;
  syncBusy();

  let full = '';
  const sources = new Map();
  const queries = new Set();
  try {
    // history passed to buildChat excludes the message we're about to send
    if (!s.chat) {
      const prior = s.history.slice(0, -1);
      s.chat = buildChat(role, { history: prior });
    }
    const stream = await s.chat.sendMessageStream({ message: text });
    for await (const chunk of stream) {
      if (chunk.text) {
        full += chunk.text;
        bubble.innerHTML = renderMd(full);
        if (s.thread.hidden === false) scrollToBottom();
      }
      const gm = chunk.candidates?.[0]?.groundingMetadata;
      gm?.groundingChunks?.forEach((c) => { if (c.web?.uri) sources.set(c.web.uri, c.web); });
      gm?.webSearchQueries?.forEach((q) => queries.add(q));
    }
    if (!full) full = '_(No response — try rephrasing.)_';
    bubble.innerHTML = renderMd(full);
    const src = { links: [...sources.values()].map(({ uri, title }) => ({ uri, title })), queries: [...queries] };
    renderSources(row, src.links, src.queries);
    const reply = { role: 'model', text: full, sources: src.links.length || src.queries.length ? src : undefined };
    s.history.push(reply);
    persistChat(role.id, s.history.slice(-2));
  } catch (err) {
    console.error(err);
    row.classList.add('error');
    bubble.innerHTML = renderMd(friendlyError(err));
    s.history.pop(); // drop the unanswered user turn from model history
    s.chat = null;
  } finally {
    s.busy = false;
    syncBusy();
    scrollToBottom();
  }
}

function friendlyError(err) {
  const msg = String(err?.message || err);
  if (/API key not valid|API_KEY_INVALID|PERMISSION_DENIED|401|403/i.test(msg))
    return '**Your API key was rejected.** Open ⚙ Settings and paste a valid Gemini API key.';
  if (/not found|404|is not supported/i.test(msg))
    return `**Model \`${settings.model}\` isn't available for this key.** Change the model in ⚙ Settings.\n\n\`${msg.slice(0, 240)}\``;
  if (/429|quota|RESOURCE_EXHAUSTED/i.test(msg))
    return '**Rate limit / quota reached.** Wait a moment and try again.';
  return `**Something went wrong.**\n\n\`${msg.slice(0, 300)}\``;
}

function syncBusy() {
  const busy = sessions[activeId].busy;
  els.sendBtn.disabled = busy;
  els.statusPill.classList.toggle('busy', busy);
  els.statusText.textContent = busy ? (settings.search ? 'Thinking + searching' : 'Thinking') : settings.apiKey ? 'Ready' : 'No API key';
  els.statusPill.classList.toggle('off', !settings.apiKey);
}

// ---------- composer ----------
function autosize() {
  els.input.style.height = 'auto';
  els.input.style.height = Math.min(els.input.scrollHeight, 180) + 'px';
}
els.input.addEventListener('input', autosize);
els.input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send(els.input.value);
  }
});
els.composer.addEventListener('submit', (e) => { e.preventDefault(); send(els.input.value); });

els.resetBtn.addEventListener('click', () => {
  const s = sessions[activeId];
  if (s.busy) return;
  s.history = [];
  s.chat = null;
  s.thread.innerHTML = '';
  ensureWelcome();
  renderStarters();
  saveGuest(activeId);
  if (backend.getUser()) backend.clearChat(activeId).catch((e) => toast(`Couldn't clear saved chat: ${e.message}`, true));
});

// ---------- persistence (Supabase, when signed in) ----------
// Guests: chats live in this browser only (so they survive the magic-link redirect
// and get uploaded on first sign-in). Signed in: chats live in Supabase.
const guestKey = (rid) => `prep.guest.${rid}`;
function saveGuest(rid) {
  if (backend.getUser()) return;
  const h = sessions[rid].history;
  h.length ? store.set(guestKey(rid), JSON.stringify(h.slice(-200))) : store.del(guestKey(rid));
}
function loadGuest() {
  for (const rid of Object.keys(sessions)) {
    try {
      const h = JSON.parse(store.get(guestKey(rid)) || '[]');
      if (Array.isArray(h) && h.length) { sessions[rid].history = h; renderThread(rid); }
    } catch {}
  }
}
const clearGuest = () => Object.keys(sessions).forEach((rid) => store.del(guestKey(rid)));

function persistChat(roleId, messages) {
  if (!backend.getUser()) { saveGuest(roleId); return; }
  backend.saveMessages(roleId, messages).catch((e) => toast(`Couldn't save chat: ${e.message}`, true));
}

/** Rebuild a role's thread DOM from its history (used after loading from the backend). */
function renderThread(roleId) {
  const s = sessions[roleId];
  s.thread.innerHTML = '';
  s.chat = null;
  for (const m of s.history) {
    if (m.role === 'user') addBubble(s, 'user', escapeHtml(m.text).replace(/\n/g, '<br>'));
    else {
      const row = addBubble(s, 'model', renderMd(m.text));
      if (m.sources) renderSources(row, m.sources.links, m.sources.queries);
    }
  }
  if (roleId === activeId) { ensureWelcome(); renderStarters(); scrollToBottom(true); }
}

let toastTimer;
function toast(msg, isError = false) {
  els.toast.textContent = msg;
  els.toast.classList.toggle('error', isError);
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), isError ? 6000 : 3000);
}

// ---------- search toggle ----------
function setSearch(on) {
  settings.search = on;
  store.set(LS.search, String(on));
  els.searchChip.setAttribute('aria-pressed', String(on));
  els.searchSwitch.setAttribute('aria-checked', String(on));
  invalidateChats();
  syncBusy();
}
els.searchChip.addEventListener('click', () => setSearch(!settings.search));
els.searchSwitch.addEventListener('click', () => {
  els.searchSwitch.setAttribute('aria-checked', String(els.searchSwitch.getAttribute('aria-checked') !== 'true'));
});

// ---------- settings drawer ----------
function openDrawer(focus) {
  els.keyInput.value = settings.apiKey;
  els.modelInput.value = settings.model;
  els.searchSwitch.setAttribute('aria-checked', String(settings.search));
  els.drawer.classList.add('open');
  els.drawer.setAttribute('aria-hidden', 'false');
  els.scrim.classList.add('show');
  setTimeout(() => (focus === 'account' && !backend.getUser() ? els.loginEmail : els.keyInput).focus(), 50);
}
function closeDrawer() {
  els.drawer.classList.remove('open');
  els.drawer.setAttribute('aria-hidden', 'true');
  els.scrim.classList.remove('show');
}
els.settingsBtn.addEventListener('click', () => openDrawer());
els.closeDrawer.addEventListener('click', closeDrawer);
els.scrim.addEventListener('click', closeDrawer);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });

els.toggleKey.addEventListener('click', () => {
  const show = els.keyInput.type === 'password';
  els.keyInput.type = show ? 'text' : 'password';
  els.toggleKey.textContent = show ? 'Hide' : 'Show';
});

els.saveSettings.addEventListener('click', () => {
  settings.apiKey = els.keyInput.value.trim();
  settings.model = els.modelInput.value.trim() || DEFAULT_MODEL;
  settings.apiKey ? store.set(LS.key, settings.apiKey) : store.del(LS.key);
  store.set(LS.model, settings.model);
  setSearch(els.searchSwitch.getAttribute('aria-checked') === 'true');
  invalidateChats();
  syncBusy();
  closeDrawer();
  if (!settings.apiKey) openGate();
});

els.clearKey.addEventListener('click', () => {
  settings.apiKey = '';
  els.keyInput.value = '';
  store.del(LS.key);
  ai = null;
  invalidateChats();
  syncBusy();
  closeDrawer();
  openGate();
});

// ---------- account (Supabase auth) ----------
function renderAccount(user) {
  els.accountOut.hidden = Boolean(user);
  els.accountIn.hidden = !user;
  els.accountBtn.classList.toggle('signed-in', Boolean(user));
  const label = user ? `Account: ${user.email}` : 'Sign in';
  els.accountBtn.setAttribute('aria-label', label);
  els.accountBtn.title = label;
  if (user) {
    els.accountEmail.textContent = user.email;
    els.avatar.textContent = els.accountBtn.dataset.initial = (user.email || '?')[0].toUpperCase();
  }
}

let prevUserId = null;
async function onUserChanged(user) {
  renderAccount(user);
  const wasSignedIn = Boolean(prevUserId);
  prevUserId = user?.id ?? null;
  if (!user) {
    if (!wasSignedIn) return; // first load as a guest: keep the browser-saved chats
    // signed out: drop the previous user's data from the screen
    toast('Signed out');
    Object.keys(sessions).forEach((rid) => {
      const s = sessions[rid];
      s.history = [];
      s.quiz = newQuizState(s.quiz);
      renderThread(rid);
    });
    applyMode();
    return;
  }
  els.loginMsg.textContent = '';
  closeDrawer();
  Object.values(sessions).forEach((s) => { s.quiz.history = null; });
  applyMode();
  try {
    await Promise.all(Object.keys(sessions).map(async (rid) => {
      const s = sessions[rid];
      const remote = await backend.loadChat(rid);
      if (!remote.length && s.history.length) {
        // first sign-in: keep the guest conversation by uploading it to the account
        await backend.saveMessages(rid, s.history);
        return;
      }
      // the account already has a conversation for this role: it wins over the guest one
      if (s.busy) return;
      s.history = remote;
      renderThread(rid);
    }));
    clearGuest();
    applyMode();
    toast(`Signed in as ${user.email} · history synced`);
  } catch (e) {
    toast(`Couldn't load your history: ${e.message}`, true);
  }
}

els.loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = els.loginEmail.value.trim();
  if (!email) return;
  const btn = els.loginForm.querySelector('button');
  btn.disabled = true;
  els.loginMsg.textContent = 'Sending…';
  try {
    await backend.sendMagicLink(email);
    els.loginMsg.textContent = `Check ${email} for a sign-in link.`;
  } catch (err) {
    els.loginMsg.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});
els.signOutBtn.addEventListener('click', () => backend.signOut().catch((e) => toast(e.message, true)));
els.accountBtn.addEventListener('click', () => openDrawer('account'));

// ---------- api key gate ----------
function openGate() { els.gate.hidden = false; setTimeout(() => els.gateKey.focus(), 50); }
els.gateForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const k = els.gateKey.value.trim();
  if (!k) return;
  settings.apiKey = k;
  store.set(LS.key, k);
  invalidateChats();
  els.gate.hidden = true;
  syncBusy();
  els.input.focus();
});

// ---------- boot ----------
els.searchChip.setAttribute('aria-pressed', String(settings.search));
renderRoleKeys();
applyRole();
if (!settings.apiKey) openGate();
loadGuest();
applyMode();
els.account.hidden = !backend.backendEnabled;
els.accountBtn.hidden = !backend.backendEnabled;
backend.watchAuth(onUserChanged);

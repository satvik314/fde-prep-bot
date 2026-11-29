import { Type } from '@google/genai';

const COUNTS = [5, 10, 15];
const DIFFICULTIES = ['Mixed', 'Easy', 'Medium', 'Hard'];
const LETTERS = ['A', 'B', 'C', 'D'];

const QUIZ_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    questions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          topic: { type: Type.STRING, description: '1-3 word topic label' },
          difficulty: { type: Type.STRING, enum: ['Easy', 'Medium', 'Hard'] },
          question: { type: Type.STRING },
          options: { type: Type.ARRAY, items: { type: Type.STRING }, minItems: '4', maxItems: '4' },
          answerIndex: { type: Type.INTEGER, description: '0-based index of the correct option' },
          explanation: { type: Type.STRING },
        },
        required: ['topic', 'difficulty', 'question', 'options', 'answerIndex', 'explanation'],
        propertyOrdering: ['topic', 'difficulty', 'question', 'options', 'answerIndex', 'explanation'],
      },
    },
  },
  required: ['questions'],
};

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const lastKey = (roleId) => `prep.quiz.last.${roleId}`;

export function newQuizState(prev) {
  return {
    phase: 'setup', // setup | loading | question | results
    count: prev?.count ?? 10,
    difficulty: prev?.difficulty ?? 'Mixed',
    focus: prev?.focus ?? '',
    questions: [],
    answers: [],
    times: [],
    idx: 0,
    qStart: 0,
    analysis: '',
    analysisState: 'idle', // idle | streaming | done | error
    error: '',
    runId: 0,
    attemptId: null,      // set once saved to the backend
    attemptSave: null,    // pending save promise
    savedAt: null,        // set when viewing an attempt loaded from history
    history: null,        // recent attempts list (setup screen), null = not loaded
  };
}

function shuffleQuestion(q) {
  const order = [0, 1, 2, 3].sort(() => Math.random() - 0.5);
  return { ...q, options: order.map((i) => q.options[i]), answerIndex: order.indexOf(q.answerIndex) };
}

function parseQuiz(text, count) {
  const clean = String(text || '').replace(/^```(?:json)?\s*|\s*```$/g, '');
  const data = JSON.parse(clean);
  const qs = (data.questions || [])
    .filter((q) => q && q.question && Array.isArray(q.options) && q.options.length === 4
      && Number.isInteger(q.answerIndex) && q.answerIndex >= 0 && q.answerIndex < 4)
    .slice(0, count)
    .map(shuffleQuestion);
  if (!qs.length) throw new Error('The model returned no usable questions. Try again.');
  return qs;
}

const fmtTime = (ms) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * Renders and drives the quiz for whichever role is active.
 * ctx: { root, getClient, getModel, getRole, getState, renderMd, escapeHtml, needKey, onPractice, onExit }
 */
export class Quiz {
  constructor(ctx) {
    this.ctx = ctx;
    this.root = ctx.root;
  }

  get role() { return this.ctx.getRole(); }
  get st() { return this.ctx.getState(); }
  isActive(roleId) { return this.role.id === roleId && !this.root.hidden; }

  render() {
    const { st } = this;
    const view = { setup: this.viewSetup, loading: this.viewLoading, question: this.viewQuestion, results: this.viewResults }[st.phase];
    this.root.innerHTML = view.call(this);
    this.bind();
    if (st.phase === 'question' && !st.qStart) st.qStart = performance.now();
  }

  // ---------- views ----------
  viewSetup() {
    const { st, role } = this;
    const esc = this.ctx.escapeHtml;
    const last = store.get(lastKey(role.id));
    const seg = (name, values, current) => values.map((v) =>
      `<button type="button" class="seg-btn" data-${name}="${v}" aria-pressed="${v === current}">${v}</button>`).join('');
    return `
      <div class="quiz-card quiz-setup">
        <div class="quiz-kicker">KNOWLEDGE CHECK · JOB ${role.code}</div>
        <h2>${esc(role.title)} quiz</h2>
        <p class="quiz-lede">Multiple-choice questions written fresh by Gemini for this role. Answer them all, then get a score, a topic breakdown and an AI analysis of where you stand.</p>
        ${st.error ? `<div class="quiz-error">${esc(st.error)}</div>` : ''}
        <div class="quiz-field">
          <span class="field-label">Questions</span>
          <div class="seg">${seg('count', COUNTS, st.count)}</div>
        </div>
        <div class="quiz-field">
          <span class="field-label">Difficulty</span>
          <div class="seg">${seg('difficulty', DIFFICULTIES, st.difficulty)}</div>
        </div>
        <label class="quiz-field">
          <span class="field-label">Focus areas <em>(optional)</em></span>
          <input type="text" class="quiz-focus" value="${esc(st.focus)}" placeholder="${role.id === 'fde' ? 'e.g. RAG, agents, evals' : role.id === 'pm' ? 'e.g. metrics, model trade-offs' : 'e.g. trust, conversational UX'}" />
        </label>
        <div class="quiz-actions">
          <button type="button" class="primary-btn" data-act="start">Start quiz →</button>
          ${last && !this.ctx.backend.signedIn() ? `<span class="quiz-last">Last attempt: <b>${last.score}/${last.total}</b> · ${esc(last.difficulty)} · ${new Date(last.at).toLocaleDateString()}</span>` : ''}
        </div>
      </div>
      ${this.viewHistory()}`;
  }

  viewHistory() {
    const be = this.ctx.backend;
    if (!be.enabled) return '';
    if (!be.signedIn()) {
      return `<div class="quiz-card quiz-history muted-card">
        <span>Sign in to save every attempt and its AI analysis to your account.</span>
        <button type="button" class="ghost-btn" data-act="signin">Sign in</button></div>`;
    }
    const h = this.st.history;
    const spinner = `<div class="quiz-card quiz-history"><h3 class="card-h">Your attempts</h3><span class="typing"><i></i><i></i><i></i></span></div>`;
    if (h?.loading) return spinner;
    if (h == null) { this.loadHistory(); return `<div class="quiz-card quiz-history"><h3 class="card-h">Your attempts</h3><span class="typing"><i></i><i></i><i></i></span></div>`; }
    if (h.error) return `<div class="quiz-card quiz-history"><h3 class="card-h">Your attempts</h3><div class="quiz-error">${this.ctx.escapeHtml(h.error)}</div></div>`;
    if (!h.length) return `<div class="quiz-card quiz-history"><h3 class="card-h">Your attempts</h3><p class="quiz-lede">No attempts yet. Your results will appear here.</p></div>`;
    return `<div class="quiz-card quiz-history"><h3 class="card-h">Your attempts</h3>
      <div class="attempts">${h.map((a) => {
        const p = Math.round((a.score / a.total) * 100);
        return `<button type="button" class="attempt" data-attempt="${a.id}">
          <span class="attempt-score ${p < 50 ? 'low' : p < 80 ? 'mid' : 'high'}">${p}%</span>
          <span class="attempt-meta"><b>${a.score}/${a.total}</b> · ${this.ctx.escapeHtml(a.difficulty)}</span>
          <span class="attempt-date">${new Date(a.created_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span>
          <span class="attempt-go">View →</span>
        </button>`;
      }).join('')}</div></div>`;
  }

  async loadHistory() {
    const { st, role } = this;
    st.history = { loading: true };
    try {
      const rows = await this.ctx.backend.listAttempts(role.id);
      st.history = rows;
    } catch (e) {
      st.history = { error: `Couldn't load attempts: ${e.message}` };
    }
    if (this.isActive(role.id) && st.phase === 'setup') this.render();
  }

  async openAttempt(id) {
    const { st, role } = this;
    try {
      const a = await this.ctx.backend.getAttempt(id);
      Object.assign(st, newQuizState(st), {
        phase: 'results',
        difficulty: a.difficulty,
        focus: a.focus || '',
        questions: a.questions,
        answers: a.answers,
        times: [a.duration_ms || 0],
        analysis: a.analysis || '',
        analysisState: a.analysis ? 'done' : 'idle',
        attemptId: a.id,
        savedAt: a.created_at,
        history: st.history,
      });
      if (this.isActive(role.id)) { this.render(); this.ctx.scrollTop?.(); }
    } catch (e) {
      this.ctx.backend.onError("Couldn't open that attempt", e);
    }
  }

  viewLoading() {
    const { st } = this;
    return `
      <div class="quiz-card quiz-loading">
        <div class="loader"><i></i><i></i><i></i><i></i></div>
        <h3>Writing ${st.count} ${st.difficulty === 'Mixed' ? '' : st.difficulty.toLowerCase() + ' '}questions…</h3>
        <p class="quiz-lede">This takes a few seconds.</p>
        <button type="button" class="ghost-btn" data-act="cancel">Cancel</button>
      </div>`;
  }

  viewQuestion() {
    const { st } = this;
    const q = st.questions[st.idx];
    const n = st.questions.length;
    const answered = st.answers.filter((a) => a != null).length;
    const chosen = st.answers[st.idx];
    const isLast = st.idx === n - 1;
    const md = this.ctx.renderMd;
    return `
      <div class="quiz-card quiz-question">
        <div class="quiz-top">
          <span class="quiz-count">QUESTION ${st.idx + 1} / ${n}</span>
          <span class="quiz-tags"><span class="tag">${this.ctx.escapeHtml(q.topic || 'General')}</span><span class="tag tag-dim">${this.ctx.escapeHtml(q.difficulty || '')}</span></span>
          <button type="button" class="ghost-btn" data-act="quit">Quit</button>
        </div>
        <div class="quiz-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${n}" aria-valuenow="${answered}">
          ${st.questions.map((_, i) => `<i class="${i === st.idx ? 'cur' : ''} ${st.answers[i] != null ? 'done' : ''}"></i>`).join('')}
        </div>
        <div class="quiz-q">${md(q.question)}</div>
        <div class="quiz-options" role="radiogroup">
          ${q.options.map((o, i) => `
            <button type="button" class="opt" role="radio" data-opt="${i}" aria-checked="${chosen === i}">
              <kbd>${LETTERS[i]}</kbd><span>${md(o)}</span>
            </button>`).join('')}
        </div>
        <div class="quiz-nav">
          <button type="button" class="ghost-btn" data-act="prev" ${st.idx === 0 ? 'disabled' : ''}>← Back</button>
          <span class="quiz-hint">Keys A–D or 1–4 · Enter to continue</span>
          <button type="button" class="primary-btn" data-act="next">${isLast ? 'Finish & analyse' : chosen == null ? 'Skip →' : 'Next →'}</button>
        </div>
      </div>`;
  }

  viewResults() {
    const { st } = this;
    const esc = this.ctx.escapeHtml;
    const md = this.ctx.renderMd;
    const r = this.results();
    const topics = Object.entries(r.byTopic).sort((a, b) => a[1].correct / a[1].total - b[1].correct / b[1].total);
    const analysisBody = st.analysisState === 'idle'
      ? '<p class="quiz-lede">No analysis was saved for this attempt.</p><button type="button" class="ghost-btn" data-act="analyse">Run AI analysis</button>'
      : st.analysisState === 'error'
      ? `<div class="quiz-error">${esc(st.error)}</div><button type="button" class="ghost-btn" data-act="analyse">Retry analysis</button>`
      : st.analysis ? md(st.analysis) : '<span class="typing"><i></i><i></i><i></i></span>';
    return `
      <div class="quiz-results">
        <div class="quiz-card score-card">
          <div class="ring" style="--p:${r.pct}"><span>${r.pct}<small>%</small></span></div>
          <div class="score-meta">
            <div class="quiz-kicker">${st.savedAt ? `SAVED ATTEMPT · ${esc(new Date(st.savedAt).toLocaleDateString())}` : 'QUIZ COMPLETE'} · ${esc(this.role.title.toUpperCase())}</div>
            <h2>${r.correct} / ${r.total} correct</h2>
            <p>${st.difficulty} · ${fmtTime(r.totalTime)} total · ${r.skipped ? `${r.skipped} skipped` : 'none skipped'}${this.saveNote()}</p>
            <div class="quiz-actions">
              <button type="button" class="primary-btn" data-act="practice" ${r.weak.length ? '' : 'disabled'}>Practice weak areas in interview</button>
              <button type="button" class="ghost-btn" data-act="again">New quiz</button>
              <button type="button" class="ghost-btn" data-act="exit">Back to interview</button>
            </div>
          </div>
        </div>

        <div class="quiz-card">
          <h3 class="card-h">Topic breakdown</h3>
          <div class="topics">
            ${topics.map(([t, v]) => {
              const p = Math.round((v.correct / v.total) * 100);
              return `<div class="topic-row"><span class="topic-name">${esc(t)}</span>
                <span class="bar"><i style="width:${p}%" class="${p < 50 ? 'low' : p < 80 ? 'mid' : 'high'}"></i></span>
                <span class="topic-score">${v.correct}/${v.total}</span></div>`;
            }).join('')}
          </div>
        </div>

        <div class="quiz-card analysis-card">
          <h3 class="card-h">AI analysis ${st.analysisState === 'streaming' ? '<span class="live">LIVE</span>' : ''}</h3>
          <div class="analysis bubble-md" id="quizAnalysis">${analysisBody}</div>
        </div>

        <div class="quiz-card">
          <h3 class="card-h">Question review</h3>
          <div class="review">
            ${st.questions.map((q, i) => {
              const a = st.answers[i];
              const ok = a === q.answerIndex;
              const mark = a == null ? 'skip' : ok ? 'ok' : 'bad';
              return `<details class="rev ${mark}">
                <summary><span class="rev-mark">${a == null ? '–' : ok ? '✓' : '✕'}</span>
                  <span class="rev-n">Q${i + 1}</span><span class="rev-topic">${esc(q.topic || '')}</span>
                  <span class="rev-q">${esc(q.question.replace(/[*_`#>]/g, '').slice(0, 110))}</span></summary>
                <div class="rev-body">
                  <div class="quiz-q">${md(q.question)}</div>
                  <ul class="rev-opts">${q.options.map((o, j) => `
                    <li class="${j === q.answerIndex ? 'correct' : j === a ? 'picked' : ''}">
                      <kbd>${LETTERS[j]}</kbd><span>${md(o)}</span>
                      ${j === q.answerIndex ? '<em>correct</em>' : j === a ? '<em>your answer</em>' : ''}
                    </li>`).join('')}</ul>
                  <div class="rev-exp">${md(q.explanation)}</div>
                </div>
              </details>`;
            }).join('')}
          </div>
        </div>
      </div>`;
  }

  saveNote() {
    const { st } = this;
    const be = this.ctx.backend;
    if (!be.enabled || st.savedAt) return '';
    if (st.attemptId) return ' · <span class="saved-ok">✓ saved to your account</span>';
    if (st.attemptSave) return ' · saving…';
    return be.signedIn() ? '' : ' · <button type="button" class="link-btn" data-act="signin">sign in to save results</button>';
  }

  // ---------- events ----------
  bind() {
    const { st } = this;
    this.root.querySelectorAll('[data-count]').forEach((b) => b.addEventListener('click', () => { st.count = +b.dataset.count; this.render(); }));
    this.root.querySelectorAll('[data-difficulty]').forEach((b) => b.addEventListener('click', () => { st.difficulty = b.dataset.difficulty; this.render(); }));
    const focus = this.root.querySelector('.quiz-focus');
    focus?.addEventListener('input', () => { st.focus = focus.value; });
    focus?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.start(); } });
    this.root.querySelectorAll('[data-opt]').forEach((b) => b.addEventListener('click', () => this.choose(+b.dataset.opt)));
    this.root.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => this.act(b.dataset.act)));
    this.root.querySelectorAll('[data-attempt]').forEach((b) => b.addEventListener('click', () => this.openAttempt(b.dataset.attempt)));
  }

  act(name) {
    const { st } = this;
    switch (name) {
      case 'start': return this.start();
      case 'cancel': st.runId++; st.phase = 'setup'; return this.render();
      case 'quit':
        if (!confirm('Quit this quiz? Your answers will be lost.')) return;
        Object.assign(st, newQuizState(st));
        return this.render();
      case 'prev': return this.go(st.idx - 1);
      case 'next': return st.idx === st.questions.length - 1 ? this.finish() : this.go(st.idx + 1);
      case 'again': Object.assign(st, newQuizState(st)); return this.render();
      case 'signin': return this.ctx.backend.signIn();
      case 'exit': return this.ctx.onExit();
      case 'analyse': return this.analyse();
      case 'practice': {
        const r = this.results();
        return this.ctx.onPractice(
          `I just took a ${st.difficulty.toLowerCase()} ${this.role.title} quiz and scored ${r.correct}/${r.total}. ` +
          `My weakest areas were: ${r.weak.join(', ')}. Run a focused mock interview on those areas, starting with the weakest.`,
        );
      }
    }
  }

  handleKey(e) {
    const { st } = this;
    if (st.phase !== 'question') return;
    const k = e.key.toLowerCase();
    const idx = ['a', 'b', 'c', 'd'].indexOf(k) >= 0 ? ['a', 'b', 'c', 'd'].indexOf(k) : ['1', '2', '3', '4'].indexOf(k);
    if (idx >= 0) { e.preventDefault(); this.choose(idx); }
    else if (k === 'enter') { e.preventDefault(); this.act('next'); }
    else if (k === 'arrowleft' && st.idx > 0) { e.preventDefault(); this.go(st.idx - 1); }
    else if (k === 'arrowright' && st.idx < st.questions.length - 1) { e.preventDefault(); this.go(st.idx + 1); }
  }

  choose(i) {
    const { st } = this;
    st.answers[st.idx] = i;
    this.root.querySelectorAll('[data-opt]').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.opt === i)));
    const next = this.root.querySelector('[data-act="next"]');
    if (next && st.idx < st.questions.length - 1) next.textContent = 'Next →';
    this.root.querySelectorAll('.quiz-progress i')[st.idx]?.classList.add('done');
  }

  stamp() {
    const { st } = this;
    if (st.qStart) st.times[st.idx] = (st.times[st.idx] || 0) + (performance.now() - st.qStart);
    st.qStart = 0;
  }

  go(i) {
    const { st } = this;
    if (i < 0 || i >= st.questions.length) return;
    this.stamp();
    st.idx = i;
    this.render();
  }

  results() {
    const { st } = this;
    const byTopic = {};
    let correct = 0; let skipped = 0;
    st.questions.forEach((q, i) => {
      const t = q.topic || 'General';
      byTopic[t] ??= { correct: 0, total: 0 };
      byTopic[t].total++;
      if (st.answers[i] == null) skipped++;
      if (st.answers[i] === q.answerIndex) { correct++; byTopic[t].correct++; }
    });
    const total = st.questions.length;
    const weak = Object.entries(byTopic).filter(([, v]) => v.correct < v.total)
      .sort((a, b) => a[1].correct / a[1].total - b[1].correct / b[1].total).map(([t]) => t);
    return {
      correct, total, skipped, byTopic, weak,
      pct: total ? Math.round((correct / total) * 100) : 0,
      totalTime: st.times.reduce((s, t) => s + (t || 0), 0),
    };
  }

  // ---------- gemini ----------
  async start() {
    const { st, role } = this;
    const client = this.ctx.getClient();
    if (!client) return this.ctx.needKey();
    const runId = ++st.runId;
    st.error = '';
    st.phase = 'loading';
    this.render();

    const prompt = `Create a ${st.count}-question multiple-choice quiz for a candidate preparing for a ${role.title} interview at an AI company.
Difficulty: ${st.difficulty === 'Mixed' ? 'a mix of easy, medium and hard, ramping up' : st.difficulty}.
${st.focus.trim() ? `Focus areas requested by the candidate: ${st.focus.trim()}.` : 'Cover a broad, representative spread of the areas below.'}

Areas this role is assessed on:
${role.areas}

Rules:
- Exactly 4 options per question and exactly one correct answer.
- Test applied judgment and real-world understanding, not trivia. Prefer short scenarios ("You're shipping X and see Y — what do you do first?").
- Distractors must be plausible and reflect common misconceptions; similar length to the correct option. No "all/none of the above".
- Spread the correct answer position across A-D.
- "explanation": 1-3 sentences on why the correct answer is right and why the most tempting wrong option is wrong.
- "topic": a 1-3 word label; reuse the same label for questions on the same topic so results can be grouped.`;

    try {
      const res = await client.models.generateContent({
        model: this.ctx.getModel(),
        contents: prompt,
        config: {
          systemInstruction: `You are a senior hiring manager and assessment designer for ${role.title} roles. You write precise, fair, high-signal interview quiz questions.`,
          responseMimeType: 'application/json',
          responseSchema: QUIZ_SCHEMA,
          temperature: 1,
        },
      });
      if (runId !== st.runId) return; // cancelled
      st.questions = parseQuiz(res.text, st.count);
      st.answers = new Array(st.questions.length).fill(null);
      st.times = new Array(st.questions.length).fill(0);
      st.idx = 0;
      st.qStart = 0;
      st.phase = 'question';
    } catch (err) {
      if (runId !== st.runId) return;
      console.error(err);
      st.error = this.ctx.friendlyError(err, true);
      st.phase = 'setup';
    }
    if (this.isActive(role.id)) this.render();
  }

  async persistAnalysis(st) {
    const id = st.attemptId ?? (st.attemptSave ? await st.attemptSave : null);
    if (!id || !st.analysis) return;
    try { await this.ctx.backend.saveAnalysis(id, st.analysis); } catch (e) { this.ctx.backend.onError("Couldn't save the analysis", e); }
  }

  finish() {
    const { st, role } = this;
    this.stamp();
    const r = this.results();
    store.set(lastKey(role.id), { score: r.correct, total: r.total, difficulty: st.difficulty, at: Date.now() });
    st.history = null; // refresh the list next time setup is shown
    if (this.ctx.backend.signedIn()) {
      const runId = st.runId;
      st.attemptSave = this.ctx.backend.saveAttempt({
        roleId: role.id, difficulty: st.difficulty, focus: st.focus.trim(),
        score: r.correct, total: r.total, durationMs: r.totalTime,
        questions: st.questions, answers: st.answers,
      }).then((id) => {
        if (runId !== st.runId) return null;
        st.attemptId = id;
        const note = this.isActive(role.id) && this.root.querySelector('.score-meta p');
        if (note && st.analysisState !== 'streaming') this.render();
        return id;
      }).catch((e) => { this.ctx.backend.onError("Couldn't save your attempt", e); return null; })
        .finally(() => { st.attemptSave = null; });
    }
    st.phase = 'results';
    this.render();
    this.ctx.scrollTop?.();
    this.analyse();
  }

  async analyse() {
    const { st, role } = this;
    const client = this.ctx.getClient();
    if (!client) return this.ctx.needKey();
    const runId = st.runId;
    const r = this.results();
    st.analysis = '';
    st.error = '';
    st.analysisState = 'streaming';
    if (this.isActive(role.id)) this.render();

    const lines = st.questions.map((q, i) => {
      const a = st.answers[i];
      const status = a == null ? 'SKIPPED' : a === q.answerIndex ? 'CORRECT' : 'WRONG';
      return `Q${i + 1} [${q.topic}] [${q.difficulty}] ${status} (${Math.round((st.times[i] || 0) / 1000)}s)
Question: ${q.question}
Candidate chose: ${a == null ? '(no answer)' : q.options[a]}
Correct answer: ${q.options[q.answerIndex]}`;
    }).join('\n\n');

    const prompt = `A candidate preparing for ${role.title} interviews just took a ${r.total}-question quiz (${st.difficulty} difficulty${st.focus.trim() ? `, focus: ${st.focus.trim()}` : ''}).
Score: ${r.correct}/${r.total} (${r.pct}%). Skipped: ${r.skipped}. Total time: ${fmtTime(r.totalTime)}.

Per-question results:
${lines}

Write a personalised analysis in markdown with exactly these sections:
### Verdict
One bold line with a readiness level (Not ready yet / Getting there / Interview-ready / Strong), then 1-2 sentences of summary.
### Strengths
2-3 bullets, grounded in what they got right.
### Gaps to close
For each weak topic: what the wrong option they picked reveals about their mental model, and the correct principle in one line.
### Patterns
Anything notable about speed vs accuracy, difficulty level, or skipped questions. 1-3 bullets.
### 7-day plan
A short, concrete day-by-day plan targeting the gaps (one line per day).
### Practice next
3 open-ended interview questions that probe their weakest areas.

Be specific to their actual answers, direct and encouraging. Don't restate every question. Stay under 450 words.`;

    try {
      const stream = await client.models.generateContentStream({
        model: this.ctx.getModel(),
        contents: prompt,
        config: { systemInstruction: `You are a candid, encouraging interview coach who has hired many ${role.title}s.`, temperature: 0.7 },
      });
      for await (const chunk of stream) {
        if (runId !== st.runId || st.phase !== 'results') return;
        if (!chunk.text) continue;
        st.analysis += chunk.text;
        const el = this.isActive(role.id) && this.root.querySelector('#quizAnalysis');
        if (el) el.innerHTML = this.ctx.renderMd(st.analysis);
      }
      st.analysisState = 'done';
      this.persistAnalysis(st);
    } catch (err) {
      console.error(err);
      st.analysisState = 'error';
      st.error = this.ctx.friendlyError(err, true);
    }
    if (runId === st.runId && st.phase === 'results' && this.isActive(role.id)) {
      const y = this.ctx.getScroll?.();
      this.render();
      if (y != null) this.ctx.setScroll?.(y);
    }
  }
}

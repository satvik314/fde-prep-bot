# fde-prep-bot

An AI interviewer that helps you prepare for AI roles. Built with Vite and the Gemini SDK (`@google/genai`).

**Roles:** AI Product Manager · Forward Deployed Engineer · UI/UX Designer (AI)

## Features
- Three mechanical "keycap" buttons. Each one opens its own interview room, and each room keeps its own chat history.
- A black and yellow neon grid theme. The background tint changes subtly when you switch roles.
- Bring your own Gemini API key. You enter it in the app on first launch and it is stored only in your browser's localStorage.
- Settings (⚙, top right): API key, model (default `gemini-3.8-flash`) and the Google Search tool switch.
- Google Search grounding through the Gemini SDK (`tools: [{ googleSearch: {} }]`). You can also toggle it with the **Search** chip next to the input. When it is on, answers show the search queries used and links to the sources.
- **Quiz mode:** each role has a Quiz tab. Pick 5, 10 or 15 questions, a difficulty and optional focus areas, and Gemini writes a fresh multiple-choice quiz using structured JSON output. Answer with the mouse or the A–D / 1–4 keys. At the end you get a score, a breakdown by topic, a streamed **AI analysis** (verdict, strengths, gaps, patterns, a 7-day plan and practice questions) and a review of every question. A "Practice weak areas" button starts a mock interview on the topics you missed.
- **Light and dark mode:** switch with the ☀/☾ button in the top bar. On first visit it follows your system setting, and your choice is remembered.
- Interview commands: `hint`, `model answer`, `end interview` (gives you a scorecard and a prep plan).

## Run
```bash
npm install
npm run dev
```
Build for production with `npm run build`, which writes the output to `dist/`.

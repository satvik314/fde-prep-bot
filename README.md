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

- **Accounts and sync (Supabase):** passwordless email sign-in. Signed-in users' interview chats and quiz attempts (including the AI analysis) are saved to Postgres and come back on any device, and the Quiz tab lists past attempts. Guests can still use everything: their chats are kept in the browser and uploaded on first sign-in.

## Run
```bash
npm install
npm run dev
```
The app runs on http://127.0.0.1:3000. Without Supabase settings it runs in local-only mode, with no account features. Build for production with `npm run build`, which writes the output to `dist/`.

## Backend (Supabase)
The schema lives in `supabase/migrations/`:
- `chat_messages`: one running conversation per user per role.
- `quiz_attempts`: questions, answers, score and AI analysis.

Row Level Security is enabled on both tables. Signed-in users can only read and write their own rows, logged-out visitors get no access, and after an attempt is saved only its `analysis` column can be changed.

**Local development** (needs Docker):
```bash
npm run db:start                  # Postgres, Auth, REST API and Mailpit (http://127.0.0.1:54324)
npx supabase status -o env        # copy API_URL and PUBLISHABLE_KEY into .env.local
npm run dev
```
Magic-link emails sent locally show up in Mailpit.

**Production:**
1. Create a Supabase project. Then run `npx supabase link --project-ref <ref>` and `npx supabase db push`.
2. In Authentication → URL Configuration, set the Site URL and redirect URLs to your deployed domain.
3. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in your host's environment settings. See `.env.example`.
4. Configure a custom SMTP provider. Supabase's built-in email is heavily rate-limited and only meant for testing.

Never put the `service_role` or secret key in this frontend. Only the publishable key belongs here.

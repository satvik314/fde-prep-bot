-- PREP//AI: per-user interview chat history and quiz attempts.
-- Every table is owned by a single auth user; rows are only visible to their owner.

-- ---------------------------------------------------------------------------
-- Interview chat messages (one running conversation per user per job role)
-- ---------------------------------------------------------------------------
create table public.chat_messages (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  role_id     text not null check (role_id in ('pm', 'fde', 'ux')),
  author      text not null check (author in ('user', 'model')),
  content     text not null check (char_length(content) <= 100000),
  sources     jsonb,
  created_at  timestamptz not null default now()
);

create index chat_messages_user_role_created_idx
  on public.chat_messages (user_id, role_id, created_at);

alter table public.chat_messages enable row level security;

create policy "Users read their own chat messages"
  on public.chat_messages for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users add their own chat messages"
  on public.chat_messages for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users delete their own chat messages"
  on public.chat_messages for delete to authenticated
  using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- Quiz attempts (questions, answers, score and the AI analysis)
-- ---------------------------------------------------------------------------
create table public.quiz_attempts (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  role_id      text not null check (role_id in ('pm', 'fde', 'ux')),
  difficulty   text not null check (difficulty in ('Mixed', 'Easy', 'Medium', 'Hard')),
  focus        text check (char_length(focus) <= 500),
  score        integer not null,
  total        integer not null,
  duration_ms  integer check (duration_ms >= 0),
  questions    jsonb not null,
  answers      jsonb not null,
  analysis     text check (char_length(analysis) <= 50000),
  created_at   timestamptz not null default now(),
  constraint quiz_attempts_score_range check (total between 1 and 50 and score between 0 and total)
);

create index quiz_attempts_user_role_created_idx
  on public.quiz_attempts (user_id, role_id, created_at desc);

alter table public.quiz_attempts enable row level security;

create policy "Users read their own quiz attempts"
  on public.quiz_attempts for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users add their own quiz attempts"
  on public.quiz_attempts for insert to authenticated
  with check ((select auth.uid()) = user_id);

-- Used to attach the AI analysis once it has finished streaming.
create policy "Users update their own quiz attempts"
  on public.quiz_attempts for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users delete their own quiz attempts"
  on public.quiz_attempts for delete to authenticated
  using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- Data API access: signed-in users only. Don't rely on auto-exposure.
-- ---------------------------------------------------------------------------
revoke all on public.chat_messages, public.quiz_attempts from anon, authenticated;
grant select, insert, delete on public.chat_messages to authenticated;
grant select, insert, delete on public.quiz_attempts to authenticated;
-- Only the analysis column can change after an attempt is recorded.
grant update (analysis) on public.quiz_attempts to authenticated;

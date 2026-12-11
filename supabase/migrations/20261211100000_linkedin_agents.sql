-- LinkedIn Outreach (add-on, 499 DKK per agent per month): an administrator sets up an agent with a goal (new customers,
-- partners or meeting booking), a target audience, message templates and a daily limit. The agent contacts people on
-- LinkedIn and every interested reply becomes a lead in the agent's campaign; for meeting booking the meeting is put in
-- the calendar of the assigned seller.
--
-- First version: agents run in test mode only. A test run simulates one working day with fictitious people and
-- companies ("TEST – …", numbers starting with +45 00 that cannot be dialled). Test agents are not billed.
-- Only the server (service role) reads or writes these tables.

create table if not exists nordcall.linkedin_agents (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references nordcall.teams(id) on delete cascade,
  name text not null check (length(name) between 2 and 80),
  goal text not null check (goal in ('customers', 'partners', 'meetings')),
  campaign_id uuid references nordcall.campaigns(id) on delete set null,
  lead_list_id uuid references nordcall.lead_lists(id) on delete set null,
  assigned_user_id uuid references nordcall.profiles(id) on delete set null,
  audience jsonb not null default '{}'::jsonb,
  messages jsonb not null default '{}'::jsonb,
  daily_limit int not null default 20 check (daily_limit between 5 and 40),
  mode text not null default 'test' check (mode in ('test', 'live')),
  status text not null default 'active' check (status in ('active', 'paused')),
  stats jsonb not null default '{}'::jsonb,
  runs int not null default 0,
  last_run_at timestamptz,
  created_by uuid references nordcall.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists linkedin_agents_team_idx on nordcall.linkedin_agents (team_id, created_at desc);

create table if not exists nordcall.linkedin_conversations (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references nordcall.linkedin_agents(id) on delete cascade,
  team_id uuid not null references nordcall.teams(id) on delete cascade,
  lead_id uuid references nordcall.leads(id) on delete set null,
  meeting_id uuid references nordcall.meetings(id) on delete set null,
  prospect jsonb not null,
  stage text not null default 'invited' check (stage in
    ('invited', 'connected', 'messaged', 'replied', 'interested', 'meeting_booked', 'not_interested', 'no_answer')),
  follow_ups int not null default 0,
  messages jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists linkedin_conversations_agent_idx on nordcall.linkedin_conversations (agent_id, updated_at desc);

alter table nordcall.linkedin_agents enable row level security;
alter table nordcall.linkedin_conversations enable row level security;
revoke all on nordcall.linkedin_agents, nordcall.linkedin_conversations from anon, authenticated;
grant all on nordcall.linkedin_agents, nordcall.linkedin_conversations to service_role;

notify pgrst, 'reload schema';

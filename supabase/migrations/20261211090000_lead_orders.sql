-- Bought leads: an administrator orders a number of segmented leads (with a contact person in a chosen role) that are
-- delivered straight into a campaign. Orders are processed in steps by the app (/api/lead-orders/[id]/process) and are
-- billed per delivered lead when they are completed.
--
-- Price per lead depends on the number of leads the team has bought in the calendar month (Copenhagen time),
-- including the order being completed; the whole order gets that price:
--   under 1.000 leads : 2,00 DKK
--   1.000–1.999 leads : 1,50 DKK
--   2.000 or more     : 1,00 DKK
-- Keep in sync with src/lib/lead-pricing.ts.
--
-- Test orders (demo = true) use fictitious companies with numbers that cannot be dialled. They are priced for display
-- but never billed and do not count towards the month's volume.
-- Only the server (service role) reads or writes this table.

create table if not exists nordcall.lead_orders (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references nordcall.teams(id) on delete cascade,
  campaign_id uuid references nordcall.campaigns(id) on delete set null,
  lead_list_id uuid references nordcall.lead_lists(id) on delete set null,
  assigned_user_id uuid references nordcall.profiles(id) on delete set null,
  created_by uuid references nordcall.profiles(id) on delete set null,
  filters jsonb not null default '{}'::jsonb,
  roles text[] not null default '{}',
  demo boolean not null default false,
  quantity int not null check (quantity between 100 and 5000),
  delivered int not null default 0 check (delivered >= 0),
  scanned int not null default 0 check (scanned >= 0),
  skipped jsonb not null default '{}'::jsonb,
  status text not null default 'processing' check (status in ('processing', 'paused', 'completed')),
  message text,
  search_cursor text,
  search_done boolean not null default false,
  pending jsonb not null default '[]'::jsonb,
  claimed_until timestamptz,
  billing_month date,
  unit_price numeric(6, 2),
  total_price numeric(12, 2),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists lead_orders_team_idx on nordcall.lead_orders (team_id, created_at desc);
create index if not exists lead_orders_billing_idx on nordcall.lead_orders (team_id, billing_month) where status = 'completed' and not demo;

alter table nordcall.lead_orders enable row level security;
revoke all on nordcall.lead_orders from anon, authenticated;
grant all on nordcall.lead_orders to service_role;

-- Completes an order and sets its price from the team's bought leads in the month. A lock per team keeps two orders
-- completed at the same time from both being priced without the other.
create or replace function nordcall.complete_lead_order(p_order uuid, p_message text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_order nordcall.lead_orders;
  v_month date := date_trunc('month', now() at time zone 'Europe/Copenhagen')::date;
  v_before int;
  v_unit numeric(6, 2);
begin
  select * into v_order from nordcall.lead_orders where id = p_order;
  if v_order.id is null then raise exception 'unknown order'; end if;
  perform pg_advisory_xact_lock(hashtextextended('lead_orders:' || v_order.team_id::text, 0));
  select * into v_order from nordcall.lead_orders where id = p_order for update;
  if v_order.status = 'completed' then
    return jsonb_build_object('status', 'completed', 'unit_price', v_order.unit_price, 'total_price', v_order.total_price);
  end if;
  select coalesce(sum(delivered), 0) into v_before from nordcall.lead_orders
    where team_id = v_order.team_id and billing_month = v_month and status = 'completed' and not demo;
  v_unit := case
    when v_before + v_order.delivered >= 2000 then 1.00
    when v_before + v_order.delivered >= 1000 then 1.50
    else 2.00 end;
  update nordcall.lead_orders set
    status = 'completed', message = coalesce(p_message, message), billing_month = v_month, unit_price = v_unit,
    total_price = v_unit * delivered, pending = '[]'::jsonb, claimed_until = null, completed_at = now(), updated_at = now()
  where id = p_order;
  return jsonb_build_object('status', 'completed', 'unit_price', v_unit, 'total_price', v_unit * v_order.delivered,
    'month_leads', v_before + v_order.delivered);
end;
$$;
revoke all on function nordcall.complete_lead_order(uuid, text) from public, anon, authenticated;
grant execute on function nordcall.complete_lead_order(uuid, text) to service_role;

notify pgrst, 'reload schema';

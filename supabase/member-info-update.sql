-- ============================================================
--  PILLAR · INFORMATION UPDATE CAMPAIGN
--  Run this in Supabase → SQL Editor, AFTER member-app-auth.sql
-- ============================================================
--
-- Members open bethesda.rsvp/update and type the mobile number on their church
-- record (user, 2026-12-08). Before anything shows, "Before we begin": their
-- first name, then one question from their own record, as a dropdown, never
-- their deacon (user: "question only but dont do deacon question"; "Just do one
-- question for verification"). Then they
-- see everything Pillar has on them, photo included, can Edit any line, and
-- Submit. Nothing reaches church_members until staff Approve it on Pillar's
-- home page. No text is sent.
--
-- A number the church doesn't have: they type their name instead and answer
-- two questions (app_info_find_by_name below); the number they typed is filled
-- in as their new mobile, and Pillar's home page marks the set "Found by name".
--
--   functions/member-info-update → app_login_candidates (member-app-auth.sql:
--     who is on a number) and app_info_question_facts below for the questions,
--     the same rate limits, then app_info_session_create, app_info_profile and
--     app_info_submit below.
--   Pillar's home page → member_update_requests (read) and
--     member_update_review (Approve or Decline).
--
-- The public never touches these tables: only the service role (the function)
-- writes them, and only active staff read them or approve.
--
-- Approving writes the new lines (and photo) to church_members and records it
-- in the Change Log as "Info update approved" — never "Updated", so the care
-- summaries, which read "Updated" rows, never pick it up.
--
-- Switch the form off without deploying anything:
--   update app_auth_settings set info_update_enabled = false;
--
-- Safe to run again.

begin;

-- ── The off switch ───────────────────────────────────────────
alter table public.app_auth_settings
  add column if not exists info_update_enabled boolean not null default true;

-- ── When a photo was last changed ────────────────────────────
-- So the form can tell an old picture from a recent one. Unknown (null) for
-- every photo already on file: the form asks those members whether theirs is
-- recent.
alter table public.church_members add column if not exists photo_updated_at timestamptz;

create or replace function public.church_members_photo_stamp()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if nullif(new.photo_url, '') is not null and new.photo_updated_at is null then new.photo_updated_at := now(); end if;
  elsif new.photo_url is distinct from old.photo_url then
    new.photo_updated_at := case when nullif(new.photo_url, '') is null then null else now() end;
  end if;
  return new;
end $$;
drop trigger if exists trg_members_photo_stamp on public.church_members;
create trigger trg_members_photo_stamp before insert or update of photo_url on public.church_members
  for each row execute function public.church_members_photo_stamp();

-- ── Verified visits (service role only) ──────────────────────
-- A correct code opens one of these for an hour. The page holds the token;
-- only its SHA-256 is kept here.
create table if not exists public.member_update_sessions (
  token_hash      text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  member_id       uuid not null references public.church_members(id) on delete cascade,
  code_created_at timestamptz not null,           -- when the code behind it was sent
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null
);
-- how they got in: 'phone' (their number on file) or 'name' (a number the church doesn't have: their name and
-- two questions, user 2026-12-08); a set sent from a 'name' visit says so on Pillar's home page
alter table public.member_update_sessions add column if not exists via text not null default 'phone';
alter table public.member_update_sessions drop constraint if exists member_update_sessions_via_check;
alter table public.member_update_sessions add constraint member_update_sessions_via_check check (via in ('phone', 'name'));
alter table public.member_update_sessions enable row level security;   -- no policies: service role only
revoke all on table public.member_update_sessions from anon, authenticated;

-- ── The changes, waiting for staff ───────────────────────────
create table if not exists public.member_update_requests (
  id           uuid primary key default gen_random_uuid(),
  member_id    uuid not null references public.church_members(id) on delete cascade,
  -- only the lines they changed: [{ "field": "phone", "before": "706-312-0101", "after": "(706) 312-0199" }]
  changes      jsonb not null default '[]'::jsonb check (jsonb_typeof(changes) = 'array'),
  -- the new photo: a square JPEG kept as a data URL, the way Pillar keeps every member photo
  photo        text check (photo is null or (char_length(photo) <= 600000 and photo ~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$')),
  note         text check (note is null or char_length(note) between 1 and 1000),
  submitted_at timestamptz not null default now(),
  -- replaced: they sent changes again before staff looked; the newer one stands
  status       text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'replaced')),
  reviewed_by  uuid references public.staff(id) on delete set null,
  reviewed_at  timestamptz,
  constraint member_update_requests_not_empty check (changes <> '[]'::jsonb or photo is not null or note is not null)
);
alter table public.member_update_requests add column if not exists via text not null default 'phone';
alter table public.member_update_requests drop constraint if exists member_update_requests_via_check;
alter table public.member_update_requests add constraint member_update_requests_via_check check (via in ('phone', 'name'));
create unique index if not exists member_update_requests_one_pending
  on public.member_update_requests (member_id) where status = 'pending';
create index if not exists member_update_requests_waiting
  on public.member_update_requests (submitted_at) where status = 'pending';

alter table public.member_update_requests enable row level security;
revoke all on table public.member_update_requests from anon;
revoke insert, update, delete, truncate on table public.member_update_requests from authenticated;
drop policy if exists "staff read member updates" on public.member_update_requests;
create policy "staff read member updates" on public.member_update_requests
  for select using ((select public.is_active_staff()));

-- ── The function's side ──────────────────────────────────────
-- The record a live visit belongs to: not expired, the record still eligible,
-- and its email and mobile unchanged since the code was sent.
create or replace function public.app_info_session_member(p_token_hash text)
returns uuid language sql stable security definer set search_path = ''
as $$
  select m.id
    from public.member_update_sessions s
    join public.church_members m on m.id = s.member_id
   where s.token_hash = p_token_hash
     and s.expires_at > now()
     and coalesce(m.app_not_before, '-infinity'::timestamptz) < s.code_created_at
     and public.app_member_is_eligible(m)
$$;

drop function if exists public.app_info_session_create(text, uuid, timestamptz, int);
create or replace function public.app_info_session_create(p_token_hash text, p_member_id uuid,
  p_code_created_at timestamptz, p_ttl_seconds int, p_via text default 'phone')
returns boolean language plpgsql volatile security definer set search_path = ''
as $$
begin
  insert into public.member_update_sessions (token_hash, member_id, code_created_at, expires_at, via)
  select p_token_hash, m.id, p_code_created_at,
         now() + make_interval(secs => least(greatest(p_ttl_seconds, 60), 7200)),
         case when p_via = 'name' then 'name' else 'phone' end
    from public.church_members m
   where m.id = p_member_id
     and coalesce(m.app_not_before, '-infinity'::timestamptz) < p_code_created_at
     and public.app_member_is_eligible(m);
  return found;
end $$;

-- Everything the form shows them about themselves. Never notes, tags beyond
-- their groups, status, care records or anything about sign-in. Their family
-- (names and places in the family only), their deacon's name and their groups
-- are shown but not edited here.
create or replace function public.app_info_profile(p_token_hash text)
returns jsonb language sql stable security definer set search_path = ''
as $$
  with me as (
    select m.*, coalesce(nullif(btrim(m.family_id), ''), lower(nullif(btrim(m.family_name), ''))) as fam_key
      from public.church_members m
     where m.id = public.app_info_session_member(p_token_hash)
  )
  select jsonb_build_object(
    'member_id', me.id,
    'name', btrim(me.name),
    'phone', nullif(btrim(me.phone), ''),
    'email', nullif(btrim(me.email), ''),
    'address', nullif(btrim(me.address), ''),
    'birthday', to_char(me.birthday, 'YYYY-MM-DD'),
    'gender', nullif(btrim(me.gender), ''),
    'marital_status', nullif(btrim(me.marital_status), ''),
    'photo_url', nullif(me.photo_url, ''),
    'photo_updated_at', me.photo_updated_at,
    'member_since', to_char(me.date_joined, 'YYYY-MM-DD'),
    'groups', (
      select coalesce(jsonb_agg(g.t order by lower(g.t)), '[]'::jsonb)
        from (select distinct on (lower(btrim(x))) btrim(x) as t
                from unnest(string_to_array(coalesce(me.tags, ''), ',')) as x
               where btrim(x) <> ''
               order by lower(btrim(x))) g),
    'family', (
      select coalesce(jsonb_agg(jsonb_build_object('name', btrim(f.name), 'position', nullif(btrim(f.family_position), ''))
                                order by case lower(coalesce(btrim(f.family_position), ''))
                                           when 'head' then 0 when 'spouse' then 1 when 'child' then 2 else 3 end,
                                         lower(btrim(f.name))), '[]'::jsonb)
        from public.church_members f
       where me.fam_key is not null
         and f.id <> me.id
         and coalesce(nullif(btrim(f.family_id), ''), lower(nullif(btrim(f.family_name), ''))) = me.fam_key
         and f.active is not false
         and coalesce(btrim(f.member_status), '') not ilike 'inactive'
         and nullif(btrim(f.name), '') is not null),
    'deacon', (
      select btrim(d.name) from public.church_members d
       where d.id = me.deacon_id and d.active is not false and nullif(btrim(d.name), '') is not null),
    'pending', (
      select jsonb_build_object('submitted_at', r.submitted_at, 'changes', r.changes, 'photo', r.photo, 'note', r.note)
        from public.member_update_requests r
       where r.member_id = me.id and r.status = 'pending')
  )
  from me
$$;

-- One way of writing a line, for telling a real change from a reformatting.
create or replace function public.app_info_norm(p_field text, p_value text)
returns text language sql immutable set search_path = ''
as $$
  select case
    when nullif(btrim(coalesce(p_value, '')), '') is null then null
    when p_field = 'phone' then coalesce(public.app_norm_phone(p_value), regexp_replace(p_value, '\D', '', 'g'))
    when p_field = 'email' then lower(btrim(p_value))
    else regexp_replace(btrim(p_value), '\s+', ' ', 'g')
  end
$$;

-- Their changes, kept for staff. The function has already checked and tidied
-- every value; this checks again, works out what really changed against the
-- record as it is now, and keeps one waiting set per member (sending again
-- replaces it).
--   → { status: 'saved', id, changes } · { status: 'nothing' } · { status: 'withdrawn' }
--     (they put everything back) · { status: 'session' } (the visit is over)
create or replace function public.app_info_submit(p_token_hash text, p_values jsonb, p_photo text, p_note text)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_id      uuid := public.app_info_session_member(p_token_hash);
  m         public.church_members;
  v_changes jsonb := '[]'::jsonb;
  v_key     text;
  v_new     text;
  v_old     text;
  v_date    date;
  v_photo   text := nullif(p_photo, '');
  v_note    text := nullif(btrim(coalesce(p_note, '')), '');
  v_req     uuid;
begin
  if v_id is null then return jsonb_build_object('status', 'session'); end if;
  if p_values is not null and jsonb_typeof(p_values) <> 'object' then
    raise exception 'values must be an object' using errcode = '22023';
  end if;
  select * into m from public.church_members where id = v_id for update;

  for v_key, v_new in
    select e.key, nullif(regexp_replace(btrim(coalesce(e.value #>> '{}', '')), '\s+', ' ', 'g'), '')
      from jsonb_each(coalesce(p_values, '{}'::jsonb)) e
  loop
    v_old := case v_key
      when 'name'           then nullif(btrim(m.name), '')
      when 'phone'          then nullif(btrim(m.phone), '')
      when 'email'          then nullif(btrim(m.email), '')
      when 'address'        then nullif(btrim(m.address), '')
      when 'birthday'       then to_char(m.birthday, 'YYYY-MM-DD')
      when 'gender'         then nullif(btrim(m.gender), '')
      when 'marital_status' then nullif(btrim(m.marital_status), '')
    end;
    if v_key = 'name' then
      if v_new is null or char_length(v_new) > 100 then raise exception 'bad name' using errcode = '22023'; end if;
    elsif v_key = 'phone' then
      if v_new is not null and public.app_norm_phone(v_new) is null then raise exception 'bad phone' using errcode = '22023'; end if;
    elsif v_key = 'email' then
      if v_new is not null and public.app_norm_email(v_new) is null then raise exception 'bad email' using errcode = '22023'; end if;
      v_new := public.app_norm_email(v_new);
    elsif v_key = 'address' then
      if char_length(coalesce(v_new, '')) > 300 then raise exception 'bad address' using errcode = '22023'; end if;
    elsif v_key = 'birthday' then
      if v_new is not null then
        begin
          if v_new !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'bad birthday'; end if;
          v_date := v_new::date;
        exception when others then
          raise exception 'bad birthday' using errcode = '22023';
        end;
        if v_date < date '1900-01-01' or v_date > current_date then raise exception 'bad birthday' using errcode = '22023'; end if;
        v_new := to_char(v_date, 'YYYY-MM-DD');
      end if;
    elsif v_key = 'gender' then
      if v_new is not null and v_new not in ('Male', 'Female') then raise exception 'bad gender' using errcode = '22023'; end if;
    elsif v_key = 'marital_status' then
      if v_new is not null and v_new not in ('Single', 'Married', 'Widowed', 'Divorced', 'Separated') then
        raise exception 'bad marital status' using errcode = '22023';
      end if;
    else
      raise exception 'unknown line %', v_key using errcode = '22023';
    end if;

    if public.app_info_norm(v_key, v_new) is distinct from public.app_info_norm(v_key, v_old) then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object('field', v_key, 'before', v_old, 'after', v_new));
    end if;
  end loop;

  if v_photo is not null then
    if char_length(v_photo) > 600000 or v_photo !~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$' then
      raise exception 'bad photo' using errcode = '22023';
    end if;
    if v_photo = m.photo_url then v_photo := null; end if;   -- the one already on file
  end if;
  if char_length(coalesce(v_note, '')) > 1000 then raise exception 'note too long' using errcode = '22023'; end if;

  -- a waiting set from before gives way to this one
  update public.member_update_requests
     set status = 'replaced', reviewed_at = now()
   where member_id = v_id and status = 'pending';

  if v_changes = '[]'::jsonb and v_photo is null and v_note is null then
    return jsonb_build_object('status', case when found then 'withdrawn' else 'nothing' end);
  end if;

  insert into public.member_update_requests (member_id, changes, photo, note, via)
  values (v_id, v_changes, v_photo, v_note,
          coalesce((select s.via from public.member_update_sessions s where s.token_hash = p_token_hash), 'phone'))
  returning id into v_req;
  return jsonb_build_object('status', 'saved', 'id', v_req, 'changes', jsonb_array_length(v_changes));
end $$;

-- Housekeeping, now and then from the function: finished visits, and sets
-- that were replaced a month ago.
create or replace function public.app_info_update_purge()
returns void language sql volatile security definer set search_path = ''
as $$
  delete from public.member_update_sessions where expires_at < now() - interval '1 day';
  delete from public.member_update_requests where status = 'replaced' and reviewed_at < now() - interval '30 days';
$$;

-- ── "Before we begin": what the questions are made from ───────
-- Only what they need: each person's name, address and birthday, and the names
-- of the others on their family record. The function turns these into
-- dropdowns (functions/_shared/infoQuestions.ts) and keeps the answers itself.
create or replace function public.app_info_question_facts(p_member_ids uuid[])
returns table (member_id uuid, name text, address text, birthday text, family text[])
language sql stable security definer set search_path = ''
as $$
  select m.id, m.name, m.address, m.birthday::text,
         case when nullif(btrim(m.family_id::text), '') is null then '{}'::text[]
              else array(select f.name from public.church_members f
                          where f.family_id = m.family_id and f.id <> m.id and nullif(btrim(f.name), '') is not null
                          order by f.name) end
    from public.church_members m
   where m.id = any(p_member_ids)
$$;

-- A limit looked at without counting this visit: wrong answers count only when
-- they are wrong (app_rate_hit_many counts every call).
-- Found by name: the people who could be the name typed (any word of their name is the last word typed; the
-- function checks the rest), adults the app would let sign in, never a child or an inactive record.
create or replace function public.app_info_find_by_name(p_last text)
returns table (member_id uuid, name text)
language sql stable security definer set search_path = ''
as $$
  select m.id, m.name
    from public.church_members m
   where char_length(coalesce(p_last, '')) between 1 and 40
     and lower(p_last) = any (regexp_split_to_array(lower(regexp_replace(coalesce(m.name, ''), '[''’.]', '', 'g')), '[^a-z0-9]+'))
     and public.app_member_is_eligible(m)
   limit 50
$$;

create or replace function public.app_info_rate_check(p_hits jsonb)
returns text language sql stable security definer set search_path = ''
as $$
  select x.bucket
    from jsonb_to_recordset(p_hits) as x(bucket text, key text, "limit" int, window_seconds int)
   where (select count(*) from public.app_rate_events e
           where e.bucket = x.bucket and e.key_hash = x.key
             and e.created_at > now() - make_interval(secs => x.window_seconds)) >= x."limit"
   limit 1
$$;

-- ── Staff: Approve or Decline ────────────────────────────────
-- Approve puts every changed line, and the new photo, on their record at once
-- and records it in the Change Log. Decline only marks it. Either way it
-- leaves the home page.
create or replace function public.member_update_review(p_id uuid, p_approve boolean)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  r      public.member_update_requests;
  v      jsonb;
  v_name text;
  v_who  text;
  v_what text;
begin
  if not public.is_active_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  if p_approve is null then raise exception 'approve or decline' using errcode = '22023'; end if;
  select * into r from public.member_update_requests where id = p_id for update;
  if not found then raise exception 'That update is gone.' using errcode = 'P0002'; end if;
  if r.status <> 'pending' then raise exception 'Someone already took care of that update.' using errcode = '55000'; end if;

  if p_approve then
    select coalesce(jsonb_object_agg(e ->> 'field', e -> 'after'), '{}'::jsonb) into v
      from jsonb_array_elements(r.changes) e;
    update public.church_members set
      name           = case when v ? 'name'           then coalesce(v ->> 'name', name) else name end,
      phone          = case when v ? 'phone'          then v ->> 'phone'          else phone end,
      email          = case when v ? 'email'          then v ->> 'email'          else email end,
      address        = case when v ? 'address'        then v ->> 'address'        else address end,
      birthday       = case when v ? 'birthday'       then (v ->> 'birthday')::date else birthday end,
      gender         = case when v ? 'gender'         then v ->> 'gender'         else gender end,
      marital_status = case when v ? 'marital_status' then v ->> 'marital_status' else marital_status end,
      photo_url      = coalesce(r.photo, photo_url),
      updated_at     = now()
    where id = r.member_id
    returning name into v_name;

    if to_regclass('public.change_log') is not null then
      select nullif(btrim(s.name), '') into v_who from public.staff s where s.id = auth.uid();
      select string_agg(
               case e ->> 'field'
                 when 'name' then 'Name' when 'phone' then 'Mobile' when 'email' then 'Email'
                 when 'address' then 'Home address' when 'birthday' then 'Birthday' when 'gender' then 'Gender'
                 when 'marital_status' then 'Marital status' else e ->> 'field' end
               || ': ' || coalesce(e ->> 'before', 'not set') || ' → ' || coalesce(e ->> 'after', 'not set'), '; ')
        into v_what
        from jsonb_array_elements(r.changes) e;
      if r.photo is not null then v_what := concat_ws('; ', v_what, 'a new photo'); end if;
      insert into public.change_log (member_name, action, details, changed_by)
      values (v_name, 'Info update approved', coalesce(v_what, 'No lines changed'), coalesce(v_who, 'Pillar'));
    end if;
  end if;

  update public.member_update_requests
     set status = case when p_approve then 'approved' else 'declined' end,
         reviewed_by = (select s.id from public.staff s where s.id = auth.uid()),
         reviewed_at = now()
   where id = r.id;
  return jsonb_build_object('status', case when p_approve then 'approved' else 'declined' end);
end $$;

-- ── Who may call what ────────────────────────────────────────
revoke all on function
  public.app_info_session_member(text), public.app_info_session_create(text, uuid, timestamptz, int, text),
  public.app_info_profile(text), public.app_info_submit(text, jsonb, text, text), public.app_info_update_purge(),
  public.app_info_question_facts(uuid[]), public.app_info_rate_check(jsonb), public.app_info_find_by_name(text)
  from public, anon, authenticated;
grant execute on function
  public.app_info_session_member(text), public.app_info_session_create(text, uuid, timestamptz, int, text),
  public.app_info_profile(text), public.app_info_submit(text, jsonb, text, text), public.app_info_update_purge(),
  public.app_info_question_facts(uuid[]), public.app_info_rate_check(jsonb), public.app_info_find_by_name(text)
  to service_role;
revoke all on function public.member_update_review(uuid, boolean) from public, anon;
grant execute on function public.member_update_review(uuid, boolean) to authenticated;

commit;

notify pgrst, 'reload schema';

-- What's waiting:
select count(*) filter (where status = 'pending') as waiting from public.member_update_requests;

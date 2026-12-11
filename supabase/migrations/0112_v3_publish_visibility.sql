-- 0112: the Publish dialog's choices (course-map-v3 §1 V5, §6.1 step 1: the visibility rule).
--
-- WHY. request_publish (0057, last replaced by 0063) kept only the retired keys publishAnyway / approveAndPublish of
-- its choices and dropped everything else, so the new dialog's choices never reached the worker. Under the visibility
-- rule (SITE-TYPE-CONTRACT draft 19: `website: false` = public, not listed), the dialog lists every file that would
-- become public for the first time with a tick; unticked files are held back in that Publish. "Take it off the website
-- now" is a removal-only Publish.
--
-- WHAT. request_publish(p, p_choices) now also keeps, in publish_requests.choices (its existing jsonb; no new column):
--   * hold       — text[] as a JSON array: first-time files held back in this Publish;
--   * shown      — JSON array: the first-time files the dialog showed (any other first-time file is held too);
--   * visibility — the number 2: the request came from the dialog under the visibility rule (the committed run then
--                  records `visibility: 2` in publish_runs.results; nothing else stores it);
--   * removeOnly — JSON array: a removal-only Publish of these paths (it carries no other key).
-- Holds live only on the request and the run that carries them out; nothing about them is stored beyond the run.
-- Every value is re-checked by the job (only first-time files can be held; only public paths are removed; nothing
-- under private/ is ever published, by any key). Owner or deputy only, as before; the 0063 guards are unchanged.
-- One open request per course, as before; when one is queued:
--   * a removal-only request leaves a queued full Publish as it is (the full Publish takes the page off too), and adds
--     its paths to a queued removal-only one;
--   * a full Publish replaces a queued request (also a removal-only one: the full Publish mirrors the course, so a
--     withdrawn page leaves with it).
-- The choices' size limit grows from 20 000 to 200 000 characters (the shown list of a large course's first Publish).
--
-- READ-ONLY PRE-CHECK: none (one function replaced; same signature, same grants). DEPLOY ORDER: after 0111; before the
-- web build that sends the dialog's choices (the old function would drop them, and the job would apply its defaults:
-- first-time planning pages held, everything else as before). The worker that reads them may go first.

create or replace function public.request_publish(p text, p_choices jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_role text := public.course_role(p);
  v_id uuid;
  v_status text;
  v_queued jsonb;
  v_remove boolean;
  v_choices jsonb;
  k text;
begin
  if coalesce(v_role, '') not in ('owner', 'deputy') then
    raise exception 'Only the owner or deputy publishes' using errcode = '42501';
  end if;
  if p_choices is null or jsonb_typeof(p_choices) <> 'object' or length(p_choices::text) > 200000 then
    raise exception 'Malformed publish choices' using errcode = '22023';
  end if;
  foreach k in array array['publishAnyway', 'approveAndPublish', 'hold', 'shown', 'removeOnly'] loop
    if jsonb_typeof(coalesce(p_choices -> k, '[]')) <> 'array'
       or exists (select 1 from jsonb_array_elements(coalesce(p_choices -> k, '[]')) e where jsonb_typeof(e) <> 'string') then
      raise exception 'Malformed publish choices' using errcode = '22023';
    end if;
  end loop;
  if p_choices ? 'visibility' and (p_choices -> 'visibility') is distinct from '2'::jsonb then
    raise exception 'Malformed publish choices' using errcode = '22023';
  end if;
  v_remove := p_choices ? 'removeOnly';
  if v_remove and jsonb_array_length(p_choices -> 'removeOnly') = 0 then
    raise exception 'Malformed publish choices' using errcode = '22023';
  end if;
  -- What is kept: a removal-only request carries only its paths; a full one its dialog's choices (and the retired keys).
  v_choices := case when v_remove then jsonb_build_object('removeOnly', p_choices -> 'removeOnly')
    else jsonb_strip_nulls(jsonb_build_object(
      'publishAnyway', coalesce(p_choices -> 'publishAnyway', '[]'),
      'approveAndPublish', coalesce(p_choices -> 'approveAndPublish', '[]'),
      'hold', p_choices -> 'hold',
      'shown', p_choices -> 'shown',
      'visibility', p_choices -> 'visibility')) end;

  perform pg_advisory_xact_lock(hashtextextended('publish_request:' || p, 0));
  -- Any course operation still on its way (contract v3 §13.3), checked by kind; and, for the switch-over,
  -- the older system rows that changed the manifest directly (as 0063).
  if exists (select 1 from public.write_queue where package_id = p and status in ('queued', 'processing', 'retry')
              and (kind = 'courseop' or idem_key like 'system:mode:%' or idem_key like 'system:chapters:add:%')) then
    raise exception 'A chapter status change is still being saved' using errcode = '55006';
  end if;
  select id, status, choices into v_id, v_status, v_queued from public.publish_requests
   where package_id = p and status in ('queued', 'running') limit 1 for update;
  if v_status = 'running' then
    raise exception 'Publish is already running' using errcode = '55006';
  end if;
  if v_id is not null then
    if v_remove and not (v_queued ? 'removeOnly') then
      return v_id; -- a full Publish is already on its way: it takes the page off too
    end if;
    if v_remove then
      v_choices := jsonb_build_object('removeOnly', (
        select coalesce(jsonb_agg(distinct x), '[]'::jsonb)
          from (select jsonb_array_elements_text(v_queued -> 'removeOnly') as x
                union select jsonb_array_elements_text(p_choices -> 'removeOnly')) u));
    end if;
    update public.publish_requests set by_user = (select auth.uid()), created_at = now(), choices = v_choices
     where id = v_id and status = 'queued';
    if not found then raise exception 'Publish is already running' using errcode = '55006'; end if;
    return v_id;
  end if;
  insert into public.publish_requests (package_id, by_user, choices)
  values (p, (select auth.uid()), v_choices)
  returning id into v_id;
  return v_id;
end $$;

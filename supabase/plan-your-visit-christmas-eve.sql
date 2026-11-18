-- ════════════════════════════════════════════════════════════
-- "Plan your visit!": Christmas Eve, and the 27th's one service (user, 2026-11-18)
--
-- "Which Sunday?" becomes "Which day?" and adds Thursday, December 24. "Which
-- service?" offers 5:00 PM only on the 24th and 10:30 AM only on the 27th; every
-- other Sunday keeps 8:30 and 10:30. Changes only those two questions, so any
-- edits made to the rest of the form in Pillar stay as they are.
--
-- Needs the rsvp-forms function and the site deployed with the `dates` and
-- `onDays` settings first; before that they are ignored. Safe to run more than once.
--
--   npx supabase db query --linked -f supabase/plan-your-visit-christmas-eve.sql
-- ════════════════════════════════════════════════════════════

update public.rsvp_forms
set fields = (
  select jsonb_agg(case f->>'id'
      when 'sd' then f || '{"label": "Which day?", "dates": ["2026-12-24"]}'::jsonb
      when 'sv' then f || '{"onDays": {"field": "sd", "options": {"2026-12-24": ["5:00 PM"], "2026-12-27": ["10:30 AM"]}}}'::jsonb
      else f end order by i)
  from jsonb_array_elements(fields) with ordinality as e(f, i)
), updated_at = now()
where slug = 'plan-your-visit';

select f->>'id' id, f->>'label' label, f->'dates' dates, f->'onDays' on_days
from public.rsvp_forms, jsonb_array_elements(fields) as e(f)
where slug = 'plan-your-visit' and f->>'id' in ('sd', 'sv');

-- ════════════════════════════════════════════════════════════
-- "Plan your visit!" — the Christmas sign-up at bethesda.rsvp/form/plan-your-visit
--
-- The same questions as First Baptist New Orleans' "Plan Your Visit" (user,
-- 2026-11-18), in the Christmas look, less gender ("Remove male or female
-- gender"): name, email, phone, address and birthday; other adults coming (their
-- names); kids by age group; which day (a Sunday, or Christmas Eve at 5:00 PM;
-- the 27th has the 10:30 only) and which service; from out of town,
-- and where from; any questions.
--
-- Safe to run more than once: it adds the look column if it is missing, and a
-- second run puts the questions back as they are here.
-- ════════════════════════════════════════════════════════════

alter table public.rsvp_forms
  add column if not exists look text not null default 'plain';
alter table public.rsvp_forms drop constraint if exists rsvp_forms_look_check;
alter table public.rsvp_forms
  add constraint rsvp_forms_look_check check (look in ('plain', 'christmas'));

insert into public.rsvp_forms (title, description, fields, look, status, slug)
values (
  'Plan your visit!',
  'We''re so glad you''re coming to Bethesda! Tell us a little about yourself and your family so we can be ready to welcome you.',
  '[
  {
    "id": "fn",
    "key": "first_name",
    "type": "text",
    "label": "First name",
    "required": true
  },
  {
    "id": "ln",
    "key": "last_name",
    "type": "text",
    "label": "Last name",
    "required": true
  },
  {
    "id": "em",
    "key": "email",
    "type": "email",
    "label": "What''s a good email for you?",
    "required": true
  },
  {
    "id": "ph",
    "key": "phone",
    "type": "phone",
    "label": "And a good phone number?",
    "required": true
  },
  {
    "id": "ad",
    "key": "address",
    "type": "text",
    "label": "What''s your address?",
    "required": true
  },
  {
    "id": "bd",
    "key": "birthday",
    "type": "date",
    "label": "When''s your birthday?",
    "required": true,
    "when": "past"
  },
  {
    "id": "aq",
    "type": "choice",
    "label": "Will any other adults be joining you?",
    "required": true,
    "options": [
      "Yes",
      "No"
    ]
  },
  {
    "id": "an",
    "type": "text",
    "label": "What are their names?",
    "required": true,
    "showIf": {
      "field": "aq",
      "is": "Yes"
    }
  },
  {
    "id": "kq",
    "type": "choice",
    "label": "Will any kids be joining you?",
    "required": true,
    "options": [
      "Yes",
      "No"
    ]
  },
  {
    "id": "k1",
    "type": "number",
    "label": "Preschool (babies to K)",
    "required": false,
    "group": "How many kids will be joining you?",
    "showIf": {
      "field": "kq",
      "is": "Yes"
    }
  },
  {
    "id": "k2",
    "type": "number",
    "label": "Grades 1-6",
    "required": false,
    "group": "How many kids will be joining you?",
    "showIf": {
      "field": "kq",
      "is": "Yes"
    }
  },
  {
    "id": "k3",
    "type": "number",
    "label": "Grades 7-12",
    "required": false,
    "group": "How many kids will be joining you?",
    "showIf": {
      "field": "kq",
      "is": "Yes"
    }
  },
  {
    "id": "sd",
    "type": "date",
    "label": "Which day?",
    "required": true,
    "days": [
      0
    ],
    "dates": [
      "2026-12-24"
    ],
    "when": "future",
    "group": "When do you plan to visit?"
  },
  {
    "id": "sv",
    "type": "choice",
    "label": "Which service?",
    "required": true,
    "options": [
      "8:30 AM",
      "10:30 AM"
    ],
    "onDays": {
      "field": "sd",
      "options": {
        "2026-12-24": ["5:00 PM"],
        "2026-12-27": ["10:30 AM"]
      }
    },
    "group": "When do you plan to visit?"
  },
  {
    "id": "tq",
    "type": "choice",
    "label": "Are you visiting from out of town?",
    "required": true,
    "options": [
      "I''m from out of town",
      "I''m in the area"
    ]
  },
  {
    "id": "tw",
    "type": "text",
    "label": "Where are you visiting from?",
    "required": true,
    "showIf": {
      "field": "tq",
      "is": "I''m from out of town"
    }
  },
  {
    "id": "qs",
    "type": "textarea",
    "label": "Any questions you''d like answered before you visit?",
    "required": false
  }
]'::jsonb,
  'christmas',
  'open',
  'plan-your-visit'
)
on conflict (slug) do update
  set title = excluded.title, description = excluded.description, fields = excluded.fields,
      look = excluded.look, updated_at = now();

-- Check:
--   select title, look, status, jsonb_array_length(fields) questions from rsvp_forms where slug = 'plan-your-visit';

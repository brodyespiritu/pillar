/*
 * Prayer list lines from the care notes (user, 2026-10-21: "our system should
 * take the care note and summarize it. For example, '[user] is having surgery.
 * Requests prayer.'").
 *
 * For each person: their care note and newest updates in, one short line out,
 * written to be read by a prayer team — what to pray for, and nothing a
 * hospital or a family would rather not have emailed. Counted toward the care
 * AI's monthly limit and kept in care_ai_drafts like every other AI write.
 * Uses the care AI whenever it is on, practice or live: these lines are shown
 * to whoever is sending, to read and change, before any of them go.
 *
 * Never throws: a person the AI could not write for simply has no line, and
 * the app starts their line from their care type instead.
 */

import { CARE_AI_MODEL, costOf } from './careWriter.ts';
import { aiConfigured, loadCareAi } from './careAi.ts';

const API_KEY = Deno.env.get('ANTHROPIC_API_KEY') || '';
let sdk: Promise<any> | null = null;
const loadSdk = () => (sdk ??= import('npm:@anthropic-ai/sdk@0.129.0'));

const SYSTEM = `You write lines for a church's prayer list. It is emailed to the church's prayer team.

For each person you are given their name, the kind of care they are in, and the notes staff have written about them. Write one line for each person:
- Start with their full name exactly as given.
- Say in plain, warm, everyday words what they need prayer for, in one or two short sentences, then end with "Requests prayer."
- Example: "Martha Greene is having surgery. Requests prayer."
- Use only what the notes say. Do not guess or add anything.
- Keep it general and private: no hospital names, room numbers, test results, medicines, doses or detailed diagnoses — a general word is enough (surgery, cancer treatment, an illness, a loss in the family). No other people's names, phone numbers or addresses.
- At most 25 words.
- If the notes give nothing to go on, write "<name> needs prayer."`;

const SCHEMA = {
  type: 'object',
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, line: { type: 'string' } },
        required: ['id', 'line'],
        additionalProperties: false,
      },
    },
  },
  required: ['lines'],
  additionalProperties: false,
};

const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();

export async function writePrayerLines(supabase: any, ids: string[]):
  Promise<{ lines: Record<string, string>; error?: string }> {
  if (!aiConfigured()) return { lines: {}, error: 'The AI is not set up.' };
  const setup = await loadCareAi(supabase);
  if (!setup || setup.mode === 'off') return { lines: {}, error: 'The AI is turned off in Care texts.' };
  if (setup.spentUsd >= setup.capUsd) return { lines: {}, error: `This month's AI limit ($${setup.capUsd.toFixed(2)}) is used up.` };

  const { data: rows, error } = await supabase.from('care_members')
    .select('id, full_name, category, care_notes, contact_logs(notes, created_at)')
    .in('id', ids.slice(0, 60));
  if (error) return { lines: {}, error: error.message };
  const people = (rows || []).map((m: any) => ({
    id: String(m.id),
    name: clean(m.full_name),
    care: clean(m.category),
    notes: [clean(m.care_notes), ...(m.contact_logs || [])
      .filter((l: any) => clean(l.notes))
      .sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, 2).map((l: any) => clean(l.notes))]
      .filter(Boolean).join(' / ').slice(0, 1500),
  })).filter((p: any) => p.name);
  if (!people.length) return { lines: {} };

  try {
    const Lib = (await loadSdk()).default;
    const client = new Lib({ apiKey: API_KEY, maxRetries: 1 });
    const res = await client.beta.messages.create({
      model: CARE_AI_MODEL,
      max_tokens: 1500,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      system: SYSTEM,
      messages: [{ role: 'user', content: JSON.stringify({ people }) }],
    }, { timeout: 25_000 });

    const cost = costOf(res.model, res.usage);
    const raw = res.content.map((b: any) => (b.type === 'text' ? b.text : '')).join('');
    let parsed: any = null;
    try { parsed = JSON.parse(raw); } catch { /* unreadable: no lines */ }
    const lines: Record<string, string> = {};
    for (const p of people) {
      const got = clean((parsed?.lines || []).find((l: any) => String(l.id) === p.id)?.line).slice(0, 220);
      if (!got) continue;
      /* Always about the right person: their name leads, whatever was written. */
      lines[p.id] = got.toLowerCase().startsWith(p.name.toLowerCase()) ? got : `${p.name}: ${got}`;
    }

    const u = res.usage || {};
    /* Kept as a 'preview': it counts toward the month like one, and stays off
       the Care texts review list, which is for texts that went out. */
    const { error: keepErr } = await supabase.from('care_ai_drafts').insert({
      kind: 'prayer_list', audience: 'staff', label: 'Prayer list', ref: null, mode: 'preview',
      original: `Prayer list lines for ${people.length} ${people.length === 1 ? 'person' : 'people'}`,
      people: people.map((p: any) => p.name),
      written: Object.values(lines).join('\n') || null, used: 'ai',
      problems: res.stop_reason === 'refusal' ? ['The AI declined to write these.'] : [],
      model: res.model, cost_usd: Number(cost.toFixed(5)),
      input_tokens: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0),
      output_tokens: u.output_tokens || null,
    });
    if (keepErr) console.error('prayer lines: not kept:', keepErr.message);
    return { lines };
  } catch (e) {
    console.error('prayer lines:', (e as Error)?.message || e);
    return { lines: {}, error: 'The AI could not write these just now.' };
  }
}

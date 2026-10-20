import { normPhone, formatPhone } from './conversations';
import { groupCampaigns, campaignLabel } from './campaigns';

export const sameText = b => String(b || '').replace(/\s+/g, ' ').trim();

/*
 * The history: every message sent from Texting (the library keeps one row per
 * wording, with when it last went out), each with the replies it drew —
 * grouped by groupCampaigns, the same walk the Responses tab uses, so a reply
 * is never filed differently in two places. Replies to a message the library
 * never recorded still get an entry, so no answer goes unseen.
 *
 * Shared by the texting page's Recents and Home's "Last text" tile.
 */
export function buildHistory(threads = [], library = [], contacts = []) {
  const byPhone = new Map((contacts || []).map(c => [normPhone(c.phone), c.name]));
  const nameFor = t => byPhone.get(t.key) || t.name || formatPhone(t.number);
  const campaigns = groupCampaigns(threads || [], library || [], nameFor);
  const byText = new Map(campaigns.filter(c => c.prompt).map(c => [sameText(c.prompt), c]));
  const later = (a, b) => ((a || '') > (b || '') ? a : b) || '';
  const items = [];
  const seen = new Set();
  for (const r of library || []) {
    if (!r.last_sent_at) continue;                 // saved, never sent
    const k = sameText(r.body);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    const c = byText.get(k);
    items.push({
      key: `m:${k}`, label: r.title || campaignLabel(r.body), body: r.body, type: r.message_type || 'General',
      sentAt: r.last_sent_at, to: r.target_label, people: r.recipient_count,
      replies: c?.replies || [], unread: c?.unread || 0, tally: c?.tally, showTally: !!c?.showTally,
      at: later(r.last_sent_at, c?.lastAt),
    });
  }
  for (const c of campaigns) {
    if (!c.prompt || seen.has(sameText(c.prompt))) continue;
    items.push({
      key: c.key, label: c.label, body: c.prompt, type: c.showTally ? 'Dinner' : c.isPoll ? 'Poll' : 'General',
      sentAt: null, to: null, people: null,
      replies: c.replies, unread: c.unread, tally: c.tally, showTally: c.showTally, at: c.lastAt || '',
    });
  }
  return items.sort((a, b) => b.at.localeCompare(a.at));
}

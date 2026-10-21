-- ════════════════════════════════════════════════════════════
-- Where in Pillar a text was sent from, when that page keeps its own threads
-- (user, 2026-10-21: the Guest List's texting shows "only texts sent and
-- received by the Guest page, not sms page").
--
--   sms_messages.source   'guests' for a text sent from the Guest List — its
--                         New text or a conversation there — and null for
--                         everything else. Set by send-prospect-sms. A reply
--                         belongs to the Guest List when the last text before
--                         it was one of these (lib/conversations guestThreads).
--
-- Texts sent before this ran have no source, so they are not shown there.
-- Safe to run twice.
-- ════════════════════════════════════════════════════════════

alter table sms_messages add column if not exists source text;

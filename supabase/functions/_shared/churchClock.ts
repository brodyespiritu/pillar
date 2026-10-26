/*
 * The church's wall clock, for functions that send at set local times.
 *
 * Edge functions run in UTC; these turn that into Columbus time and back, so a
 * schedule written as "8:00 AM" means 8:00 AM all year, either side of a
 * daylight-saving switch. The same reckoning cares-recap does for its texts.
 */

export const TZ = 'America/New_York';   // Ellerslie / Columbus, GA

const pad2 = (n: number) => String(n).padStart(2, '0');

/* The wall clock as a Date whose LOCAL getters return those values. */
export function wallClock(tz = TZ, at = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
    }).formatToParts(at).filter(x => x.type !== 'literal').map(x => [x.type, +x.value]),
  ) as Record<string, number>;
  const hour = p.hour === 24 ? 0 : p.hour;   // some runtimes render midnight as 24
  return new Date(p.year, p.month - 1, p.day, hour, p.minute);
}

export const isoDay = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/* A local wall-clock time as a real UTC instant, for querying timestamptz. */
export function localTimeUtc(day: Date, minutes: number, tz = TZ) {
  const localIso = `${isoDay(day)}T${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}:00`;
  const guess = new Date(`${localIso}Z`);
  const driftMs = wallClock(tz, guess).getTime() - new Date(localIso).getTime();
  return new Date(guess.getTime() - driftMs);
}

/* Which of `slots` (local minutes past midnight) this moment belongs to, or null. A slot stays
   open `retryMin` minutes, so a send that couldn't go is tried again on the next firing. */
export function currentSlot(now: Date, slots: number[], retryMin: number) {
  const mod = now.getHours() * 60 + now.getMinutes();
  return slots.find(s => mod >= s && mod < s + retryMin) ?? null;
}

/* Everything since the slot before — for the first slot of the day, since yesterday's last. */
export function windowFor(today: Date, slot: number, slots: number[]) {
  const i = slots.indexOf(slot);
  const end = localTimeUtc(today, slot);
  if (i > 0) return { start: localTimeUtc(today, slots[i - 1]), end };
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  return { start: localTimeUtc(yesterday, slots[slots.length - 1]), end };
}

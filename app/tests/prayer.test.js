import test from 'node:test';
import assert from 'node:assert/strict';
import { prayerTimes, nextPrayer, PRAYERS } from '../ui/prayer.js';

const utc = (d) => d.getUTCHours() * 60 + d.getUTCMinutes();
const day = new Date(2026, 10, 5, 12);

test('order holds across latitudes, seasons and methods', () => {
  for (const lat of [-34, 0, 10, 51.5, 60]) for (const mo of [0, 5, 11]) for (const m of ['karachi', 'mwl', 'makkah', 'isna']) {
    const t = prayerTimes(new Date(2026, mo, 21, 12), { lat, lon: 0 }, m);
    const v = ['Fajr', 'Sunrise', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'].map((k) => +t[k]);
    assert.ok(v.every((x, i) => !isNaN(x) && (!i || x > v[i - 1])), `${lat} ${mo} ${m} ${v}`);
  }
});
test('Hanafi Asr is later', () => {
  const p = { lat: 19, lon: 73 };
  assert.ok(prayerTimes(day, p, 'karachi', 2).Asr > prayerTimes(day, p, 'karachi', 1).Asr);
});
test('next prayer rolls over midnight', () => {
  const p = { lat: 19.07, lon: 72.88 };
  const isha = prayerTimes(day, p).Isha;
  const n = nextPrayer(new Date(+isha + 60000), p);
  assert.equal(n.name, 'Fajr');
  assert.equal(n.prev.name, 'Isha');
  assert.ok(n.at > isha);
});
// Set ONLINE=1 to compare with a public reference (city centres only).
for (const [city, lat, lon, method, id] of [['Mumbai', 19.076, 72.8777, 'karachi', 1], ['London', 51.5074, -0.1278, 'mwl', 3], ['Makkah', 21.4225, 39.8262, 'makkah', 4]])
  test(`matches the reference within 2 min: ${city}`, { skip: !process.env.ONLINE }, async () => {
    const r = await fetch(`https://api.aladhan.com/v1/timings/05-11-2026?latitude=${lat}&longitude=${lon}&method=${id}&timezonestring=UTC`, { signal: AbortSignal.timeout(20000) });
    const ref = (await r.json()).data.timings;
    const t = prayerTimes(day, { lat, lon }, method);
    for (const k of PRAYERS) {
      const [h, m] = ref[k].split(':').map(Number);
      const diff = Math.abs(((utc(t[k]) - h * 60 - m + 2160) % 1440) - 720);
      assert.ok(diff <= 2, `${k}: ${utc(t[k])} vs ${ref[k]}`);
    }
  });

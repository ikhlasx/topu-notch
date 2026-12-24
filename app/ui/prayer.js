// Prayer times from the sun's position. No network, no account.
const D = Math.PI / 180;
const sin = (d) => Math.sin(d * D), cos = (d) => Math.cos(d * D), tan = (d) => Math.tan(d * D);
const mod = (a, n) => ((a % n) + n) % n;

export const METHODS = {
  karachi: { name: 'Karachi (South Asia)', fajr: 18, isha: 18 },
  mwl: { name: 'Muslim World League', fajr: 18, isha: 17 },
  isna: { name: 'ISNA (North America)', fajr: 15, isha: 15 },
  egypt: { name: 'Egyptian Authority', fajr: 19.5, isha: 17.5 },
  makkah: { name: 'Umm al-Qura, Makkah', fajr: 18.5, ishaMin: 90 },
  gulf: { name: 'Gulf / Dubai', fajr: 18.2, isha: 18.2 },
  kemenag: { name: 'Kemenag (Indonesia)', fajr: 20, isha: 18 },
  singapore: { name: 'Singapore / Malaysia', fajr: 20, isha: 18 },
};
export const PRAYERS = ['Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'];

function sun(jd) {
  const d = jd - 2451545;
  const g = mod(357.529 + 0.98560028 * d, 360);
  const q = mod(280.459 + 0.98564736 * d, 360);
  const l = q + 1.915 * sin(g) + 0.02 * sin(2 * g);
  const e = 23.439 - 0.00000036 * d;
  const ra = mod(Math.atan2(cos(e) * sin(l), cos(l)) / D, 360) / 15;
  let eqt = q / 15 - ra;
  if (eqt > 12) eqt -= 24;
  if (eqt < -12) eqt += 24;
  return { decl: Math.asin(sin(e) * sin(l)) / D, eqt };
}

/** Times as Date objects for the calendar day of `date`. asr: 1 standard, 2 Hanafi. */
export function prayerTimes(date, { lat, lon }, method = 'karachi', asr = 1) {
  const m = METHODS[method] || METHODS.karachi;
  const [y, mo, d] = [date.getFullYear(), date.getMonth(), date.getDate()];
  const utc0 = Date.UTC(y, mo, d);
  const jd = utc0 / 86400000 + 2440587.5;
  // Hours after 00:00 UTC of that date; one refinement pass is within a second or two.
  const noon = (t) => 12 - lon / 15 - sun(jd + t / 24).eqt;
  const at = (angle, dir) => {
    let t = noon(12 - lon / 15);
    for (let i = 0; i < 3; i++) {
      const { decl } = sun(jd + t / 24);
      const a = typeof angle === 'function' ? angle(decl) : angle;
      const c = (sin(a) - sin(lat) * sin(decl)) / (cos(lat) * cos(decl));
      if (c < -1 || c > 1) return NaN;
      t = noon(t) + (dir * Math.acos(c)) / D / 15;
    }
    return t;
  };
  const rise = at(-0.833, -1), set = at(-0.833, 1);
  const night = 24 - (set - rise);
  // Far north the sun may never get low enough: cap by a share of the night.
  const cap = (t, angle, base, dir) => {
    const most = (angle / 60) * night;
    return Number.isNaN(t) || (t - base) * dir > most ? base + dir * most : t;
  };
  const h = {
    Fajr: cap(at(-m.fajr, -1), m.fajr, rise, -1),
    Sunrise: rise,
    Dhuhr: noon(12 - lon / 15) + 1 / 60,
    Asr: at((decl) => Math.atan(1 / (asr + tan(Math.abs(lat - decl)))) / D, 1),
    Maghrib: set,
    Isha: m.ishaMin ? set + m.ishaMin / 60 : cap(at(-m.isha, 1), m.isha, set, 1),
  };
  return Object.fromEntries(Object.entries(h).map(([k, v]) => [k, new Date(Math.round((utc0 + v * 3600000) / 60000) * 60000)]));
}

/** The next prayer after `now`, and the one before it. */
export function nextPrayer(now, place, method, asr) {
  const list = [];
  for (const off of [-1, 0, 1]) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + off, 12);
    const t = prayerTimes(day, place, method, asr);
    for (const name of PRAYERS) if (!isNaN(t[name])) list.push({ name, at: t[name] });
  }
  const i = list.findIndex((p) => p.at > now);
  return i < 1 ? null : { ...list[i], prev: list[i - 1] };
}

// HeTec Smart Advisor – Geräte aus dem o2 Online-Shop (Bestandskunden, ohne Tarif, Ratenzahlung 24 Monate).
// Quellen: Samsung = Samsung-Seite des o2 Shops, Xiaomi + Google = „Handys ohne Vertrag“.
// Ergebnis: smart-advisor/geraete.json (wird täglich von der GitHub Action „Smart-Advisor-Geräte aktualisieren“ erneuert).
// Ungültiges oder unplausibles Ergebnis: die zuletzt gültige Datei bleibt unverändert, der Schritt schlägt fehl.
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, rm, mkdir, readdir, stat } from 'node:fs/promises';

export const MONATE = 24;
export const QUELLEN = {
  Samsung: 'https://www.o2online.de/e-shop/samsung?ohne-tarif=ja&zielgruppe=bestandskunden',
  Xiaomi: 'https://www.o2online.de/e-shop/handys-ohne-vertrag?ohne-tarif=ja&zielgruppe=bestandskunden',
  Google: 'https://www.o2online.de/e-shop/handys-ohne-vertrag?ohne-tarif=ja&zielgruppe=bestandskunden'
};
const BASIS = 'https://www.o2online.de';
const DATEI = new URL('../smart-advisor/geraete.json', import.meta.url);
const DEBUG = new URL('../smart-advisor-debug.txt', import.meta.url);
const BILDER = new URL('../smart-advisor/bilder/', import.meta.url); // Gerätefotos lokal (keine externen Bild-URLs in der App)
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36';
const PREIS_MIN = 80, PREIS_MAX = 3500;
const MINDEST = { Samsung: 3, Xiaomi: 2, Google: 2 };

// Nur Smartphones: keine Bundles („mit …“, „+ …“), keine Gebrauchtgeräte, keine Uhren, Kopfhörer, Tablets, Fernseher
const AUSSCHLUSS = /(\bmit\b|\+\s*\S|gebraucht|watch|buds|\btab\b|^tv\b|scooter|\bee\b)/i;
const NAME_OK = { Samsung: /^Galaxy\s/i, Xiaomi: /^(Redmi\b|POCO\b|\d{2})/i, Google: /^Pixel\s/i };

export function speicherAusLink(uri) {
  const m = /-(\d{2,4})(gb|tb)-/i.exec(String(uri || ''));
  if (!m) return null;
  const gb = m[2].toLowerCase() === 'tb' ? Number(m[1]) * 1024 : Number(m[1]);
  return gb >= 64 ? { speicher: `${m[1]} ${m[2].toUpperCase()}`, speicherGb: gb } : null;
}

const bereinigeModell = (marke, name) => {
  let n = String(name || '').replace(/\s+/g, ' ').trim().replace(/\s+\d{2,4}\s?(GB|TB)\b/i, '').replace(/\s+5G$/i, '');
  if (marke === 'Xiaomi' && /^\d/.test(n)) n = 'Xiaomi ' + n;
  return n;
};

// Grobe Einordnung je Gerät (1–5) für die Empfehlung: Kamera, Akku, Bedienung, Preis-Leistung, Leistung.
// Grundlage: Modellreihe, Preisklasse und Stichworte im Kurztext des o2 Shops. Keine Herstellerangaben.
export function profil(marke, modell, preis, text) {
  const n = modell.toLowerCase(), t = String(text || '').toLowerCase();
  let kamera = 3, akku = 3, bedienung = 3, preisleistung = 3, leistung = 3;
  if (preis >= 1100) { kamera += 2; leistung += 2; preisleistung -= 1; }
  else if (preis >= 800) { kamera += 1; leistung += 1; }
  else if (preis < 450) { kamera -= 1; leistung -= 1; preisleistung += 2; }
  if (preis < 650) preisleistung += 1;
  if (marke === 'Google') { kamera += 1; bedienung += 2; }
  if (marke === 'Samsung') { bedienung += 1; if (/galaxy a\d/.test(n) || /\bfe\b/.test(n)) preisleistung += 1; }
  if (marke === 'Xiaomi') { akku += 1; preisleistung += 1; if (/redmi/.test(n)) akku += 1; }
  if (/ultra|pro max|pro xl/.test(n)) { akku += 1; kamera += 1; }
  if (/fold|flip/.test(n)) bedienung -= 1;
  if (/kamera|leica|foto|zoom/.test(t)) kamera += 1;
  if (/akku|ausdauer|mah|laufzeit/.test(t)) akku += 1;
  if (/leistung|gaming|performance|prozessor|snapdragon|tensor|ki\b/.test(t)) leistung += 1;
  if (/einfach|intuitiv|übersichtlich/.test(t)) bedienung += 1;
  if (/günstig|preis-leistung|preiswert/.test(t)) preisleistung += 1;
  const k = v => Math.max(1, Math.min(5, v));
  const gross = /ultra|\+|plus|pro xl|pro max|fold|note/.test(n);
  const kompakt = !gross && /(flip|pixel \d+a?$|pixel \d+ pro$|galaxy s\d+$|xiaomi \d+$)/.test(n);
  return { kamera: k(kamera), akku: k(akku), bedienung: k(bedienung), preisleistung: k(preisleistung), leistung: k(leistung),
    schnellladen: marke === 'Xiaomi' || /schnell|lädt|laden/.test(t), gross, kompakt };
}

// Ein Eintrag des o2-Katalogs (pageValue → tabs → hwCatalogValue → hardware) → Gerät oder null
export function geraetAus(h, marke) {
  const a = h?.ecommerceProductValue?.attributes || {};
  if (a.dimension165 !== marke || a.category !== 'hw-only_smartphone' || !h.externalId) return null;
  const roh = String(a.dimension164 || '');
  if (!NAME_OK[marke].test(roh) || AUSSCHLUSS.test(roh)) return null;
  if (!new RegExp('^' + MONATE + '\\s*Monate$').test(String(h.rateDurationValue || ''))) return null;
  const link = h.detailWwwAbsoluteCall?.constantPayload?.link?.uri;
  let url;
  try { url = new URL(link, BASIS); } catch { return null; }
  if (url.origin !== BASIS || url.searchParams.get('ohne-tarif') !== 'ja' || /-mit-/.test(url.pathname)) return null;
  const sp = speicherAusLink(url.pathname);
  const p = h.price;
  if (!sp || !p) return null;
  const preis = p.promotionActive ? p.promotionTotalPrice : p.totalPrice;
  const rate = p.promotionActive ? p.promotionMonthlyPrice : p.monthlyPrice;
  const anzahlung = p.promotionActive ? p.promotionOneTimePrice : p.oneTimePrice;
  const uvp = Number.isFinite(p.originalDeviceTotalPrice) && p.originalDeviceTotalPrice > 0 ? p.originalDeviceTotalPrice : preis;
  if (![preis, rate, anzahlung].every(Number.isFinite) || preis < PREIS_MIN || preis > PREIS_MAX || rate <= 0 || anzahlung < 0) return null;
  if (Math.abs(Math.round(preis * 100) - (MONATE * Math.round(rate * 100) + Math.round(anzahlung * 100))) > 2) return null;
  const modell = bereinigeModell(marke, roh);
  const name = (marke === 'Xiaomi' ? '' : marke + ' ') + modell;
  const text = String(h.highlights || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  const quelle = [h.imageUrl, h.imageUrlSmall].find(u => /^https:\/\/static\d*\.o9\.de\/[^?#]+\.(webp|png|jpe?g)$/i.test(String(u || ''))) || '';
  const slug = (marke + '-' + modell).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  // Produktfoto ohne Werbe-Aufkleber: Galeriebild 1 der Detailseite (Dateiname <urlName>-<farbe>-gallerybild-1)
  const galerie = ((/\/([a-z0-9-]+?)-\d{2,4}(?:gb|tb)-[a-z0-9-]+-details$/i.exec(url.pathname) || [])[1] || '').toLowerCase();
  return { id: String(h.externalId).replace(/\s+/g, ''), marke, modell, name, ...sp, preis, rate, anzahlung, uvp, bild: '', slug, bildQuelle: quelle, galerie,
    url: url.href, beliebt: Number(h.indexBySortingName?.BY_POPULARITY) || 999, profil: profil(marke, modell, preis, text) };
}

export function leseKatalog(html) {
  const script = html.match(/<script\b(?=[^>]*\bid=["']pageValue["'])[^>]*>([\s\S]*?)<\/script>/i);
  if (!script) throw new Error('o2-Produktkatalog fehlt');
  return (JSON.parse(script[1]).tabs || []).flatMap(t => t.hwCatalogValue?.hardware || []);
}

// Je Marke, Modell und Speicher das günstigste Angebot (Farben sind gleich teuer oder Varianten)
export function sammle(eintraege) {
  const out = new Map();
  for (const [marke, hw] of eintraege) for (const h of hw) {
    const g = geraetAus(h, marke);
    if (!g) continue;
    const key = marke + '|' + g.modell + '|' + g.speicherGb;
    const alt = out.get(key);
    if (!alt || g.preis < alt.preis || (g.preis === alt.preis && g.beliebt < alt.beliebt)) out.set(key, g);
  }
  const reihe = ['Google', 'Samsung', 'Xiaomi'];
  return [...out.values()].sort((a, b) => reihe.indexOf(a.marke) - reihe.indexOf(b.marke) || a.preis - b.preis || a.speicherGb - b.speicherGb);
}

export function pruefen(geraete, alt) {
  for (const [marke, n] of Object.entries(MINDEST)) {
    const z = geraete.filter(g => g.marke === marke).length;
    if (z < n) throw new Error(`Zu wenige ${marke}-Geräte gefunden: ${z} (mindestens ${n})`);
  }
  const vorher = alt?.geraete?.length || 0;
  if (vorher >= 8 && geraete.length < vorher * 0.5) throw new Error(`Ergebnis unplausibel klein (${geraete.length} statt bisher ${vorher})`);
}

const jetzt = () => {
  const d = new Date();
  const datum = d.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' });
  const zeit = d.toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
  return { datum, stand: `${datum} ${zeit}` };
};

// Ein Foto je Modell aus dem o2 Shop laden und unter smart-advisor/bilder/<modell>.<endung> ablegen (nur neue Modelle).
// Nicht mehr verwendete Fotos werden entfernt. Fehlt ein Foto, zeigt der Smart Advisor die Geräte-Illustration.
// Galeriebild 1 des Geräts: Dateiname <modell>-<farbe>-gallerybild-1 (kürzester Treffer = das Gerät selbst, kein Zubehör)
export function galerieBild(html, basis) {
  if (!basis) return '';
  const re = /https:\/\/static\d*\.o9\.de\/resource\/blob\/\d+\/[0-9a-f]+\/png\/([a-z0-9-]+)-data\.webp/gi;
  let m, best = '', bestLen = 1e9;
  while ((m = re.exec(html))) {
    const n = m[1].toLowerCase();
    if (!n.startsWith(basis + '-') || !n.endsWith('-gallerybild-1')) continue;
    const rest = n.length - basis.length;
    if (rest < bestLen) { best = m[0]; bestLen = rest; }
  }
  return best;
}

export async function bilderLaden(geraete, laden, seite) {
  await mkdir(BILDER, { recursive: true });
  const vorhanden = new Set(await readdir(BILDER).catch(() => []));
  const benutzt = new Set();
  for (const g of geraete) {
    const ext = (/\.(webp|png|jpe?g)$/i.exec(g.bildQuelle || '') || [])[1];
    const datei = ext ? g.slug + '.' + ext.toLowerCase().replace('jpeg', 'jpg') : '';
    if (datei && !vorhanden.has(datei) && laden) {
      let quelle = g.bildQuelle;
      if (seite && g.galerie && /\.webp$/.test(datei)) { try { quelle = galerieBild(seite(g.url), g.galerie) || quelle; } catch (e) { console.log('Detailseite nicht lesbar: ' + g.name + ' ' + e.message); } }
      console.log('Foto ' + g.slug + ': ' + (quelle === g.bildQuelle ? 'Katalogbild' : 'Galeriebild') + ' (' + g.galerie + ')');
      try { laden(quelle, new URL(datei, BILDER)); const st = await stat(new URL(datei, BILDER)); if (st.size < 800 || st.size > 1500000) throw new Error('Größe'); vorhanden.add(datei); }
      catch { await rm(new URL(datei, BILDER), { force: true }); }
    }
    if (datei && vorhanden.has(datei)) { g.bild = 'bilder/' + datei; benutzt.add(datei); }
  }
  for (const f of vorhanden) if (!benutzt.has(f)) await rm(new URL(f, BILDER), { force: true });
}

export async function speichern(geraete) {
  geraete = geraete.map(({ slug, bildQuelle, galerie, ...g }) => g);
  let alt = null;
  try { alt = JSON.parse(await readFile(DATEI, 'utf8')); } catch { alt = null; }
  pruefen(geraete, alt);
  const { datum, stand } = jetzt();
  const geaendertAm = alt && JSON.stringify(alt.geraete) === JSON.stringify(geraete) ? alt.geaendertAm : datum;
  await writeFile(DATEI, JSON.stringify({ quellen: QUELLEN, zielgruppe: 'bestandskunden', monate: MONATE, geprueft: datum, stand, geaendertAm, geraete }, null, 1) + '\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const cache = new Map();
    const abruf = url => {
      const u = url + '&ratenzahlung=' + MONATE;
      if (!cache.has(u)) cache.set(u, leseKatalog(execFileSync('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '2',
        '--max-time', '45', '--user-agent', UA, u], { encoding: 'utf8', maxBuffer: 16000000 })));
      return cache.get(u);
    };
    const geraete = sammle(Object.entries(QUELLEN).map(([marke, url]) => [marke, abruf(url)]));
    pruefen(geraete, null);
    await bilderLaden(geraete, (url, ziel) => {
      execFileSync('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '2', '--max-time', '30', '--user-agent', UA, '--output', ziel.pathname, url]);
      // auf höchstens 360 px verkleinern (ImageMagick auf dem Runner); ohne ImageMagick bleibt das Original
      try { execFileSync('convert', [ziel.pathname, '-resize', '360x360>', '-quality', '82', ziel.pathname]); } catch { /* Original behalten */ }
    }, url => execFileSync('curl', ['--fail', '--silent', '--location', '--retry', '1', '--max-time', '45', '--user-agent', UA, url], { encoding: 'utf8', maxBuffer: 16000000 }));
    await speichern(geraete);
    await rm(DEBUG, { force: true });
    console.log(geraete.length + ' Geräte aktualisiert: ' + ['Google', 'Samsung', 'Xiaomi'].map(m => m + ' ' + geraete.filter(g => g.marke === m).length).join(', '));
  } catch (e) {
    await writeFile(DEBUG, 'Smart-Advisor-Abruf fehlgeschlagen: ' + e.message + '\n');
    console.error(e.message);
    process.exitCode = 1;
  }
}

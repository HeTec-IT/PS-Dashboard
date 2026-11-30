// Regressionstests Zählerlogik, Qualität, Zeiträume (Statistik v5) – ohne Browser.
// Aufruf im Repo-Ordner: node --test tests/zaehler.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const ROOT = process.env.PS_REPO || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.__PS_USER_UID = 'uidA'; globalThis.__PS_PROFILE_NAME = 'Anna Archiv';
const S = require(path.join(ROOT, 'ps-stats.js'));
const { createZaehler, PSZeit, PSQualitaet, PSAuswertung } = S;

function memStore() { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), _m: m }; }
/** Firestore-Ersatz: set(merge)/update, optional offline (hängt) oder Fehler. */
function fakeDb() {
  const docs = new Map(); const st = { offline: false, fail: '', writes: 0 };
  const db = {
    st, docs,
    collection: c => ({ doc: id => ({
      set: (d, o) => { st.writes++; if (st.fail) return Promise.reject(Object.assign(new Error(st.fail), { code: st.fail })); if (st.offline) return new Promise(() => {}); const k = c + '/' + id; docs.set(k, o && o.merge ? { ...(docs.get(k) || {}), ...d } : { ...d }); return Promise.resolve(); },
      update: d => { st.writes++; if (st.fail) return Promise.reject(Object.assign(new Error(st.fail), { code: st.fail })); if (st.offline) return new Promise(() => {}); const k = c + '/' + id; if (!docs.has(k)) return Promise.reject(Object.assign(new Error('not-found'), { code: 'not-found' })); docs.set(k, { ...docs.get(k), ...d }); return Promise.resolve(); }
    }) })
  };
  return db;
}
function setup(opts = {}) {
  const store = opts.store || memStore(); const db = opts.db || fakeDb(); let t = opts.t || Date.parse('2026-11-30T10:00:00Z');
  const Z = createZaehler({ brand: 'o2', storage: store, getDb: () => db, now: () => t, getShop: () => ({ id: 'crailsheim', name: 'o2 Shop Crailsheim' }), timeoutMs: 50 });
  return { Z, db, store, adv: ms => { t += ms; }, time: () => t };
}
const zeilen = db => [...db.docs.entries()].filter(([k]) => k.startsWith('analytics/')).map(([, v]) => v);
const sit = n => Object.fromEntries(PSQualitaet.FELDER.map((f, i) => [f.key, { used: i < n, strokes: 0 }]));
const tick = () => new Promise(r => setTimeout(r, 0));
async function flushAll(Z) { for (let i = 0; i < 3; i++) await Z.flush(); }

test('1+2: Anwendung öffnen / Seite 1 ausfüllen – keine Zählung', async () => {
  const { Z, db } = setup();
  await flushAll(Z);
  assert.equal(zeilen(db).length, 0); assert.equal(Z.aktiv(), null);
});
test('3+4+5+6: Seite 2 genau einmal; 1↔2, Seite 3, PDF zählen nicht erneut', async () => {
  const { Z, db } = setup();
  const r1 = Z.seite2({ result: 'Anfrage', canvasStats: sit(8) });
  assert.equal(r1.gezaehlt, true); assert.match(r1.id, /^ps2-[a-z0-9]{20}$/);
  await flushAll(Z);
  assert.equal(zeilen(db).length, 1, 'sofort zentral sichtbar');
  for (let i = 0; i < 5; i++) assert.equal(Z.seite2({ result: 'Anfrage', canvasStats: sit(9) }).gezaehlt, false);
  Z.abschluss({ result: 'Angebot', canvasStats: sit(9), _quelle: 'pdf' });
  Z.abschluss({ result: 'Angebot', canvasStats: sit(9), _quelle: 'pdf' });
  await flushAll(Z);
  const z = zeilen(db); assert.equal(z.length, 1); assert.equal(z[0].id, r1.id); assert.equal(z[0].zv, 2); assert.equal(z[0].qualFelder, 9);
  assert.equal(z[0].userUid, 'uidA'); assert.equal(z[0].shopId, 'crailsheim'); assert.equal(z[0].status, 'laufend', 'PDF ändert den Status nicht'); assert.equal(z[0].result, 'Angebot');
});
test('7: Archivieren – keine neue Zählung, Datensatz bekommt Archivstatus', async () => {
  const { Z, db } = setup();
  const { id } = Z.seite2({ result: 'Anfrage', canvasStats: sit(10) });
  Z.abschluss({ result: 'Abschluss', canvasStats: sit(10) });
  Z.linkArchiv('ar-1', 'k1'); await flushAll(Z);
  Z.neueBeratung(); // Neustart nach Archivierung
  assert.equal(Z.archivEreignis('ar-1', 'complete'), true); await flushAll(Z);
  const z = zeilen(db); assert.equal(z.length, 1); assert.equal(z[0].id, id); assert.equal(z[0].archiviert, true); assert.equal(z[0].result, 'Abschluss'); assert.equal(z[0].status, 'abgeschlossen', 'Neustart nach Abschluss ≠ Abbruch');
});
test('8: Pausieren und Fortsetzen – keine Doppelzählung', async () => {
  const { Z, db } = setup();
  const { id } = Z.seite2({ result: 'Anfrage', canvasStats: sit(5) });
  Z.status('pausiert'); await flushAll(Z);
  assert.equal(zeilen(db)[0].status, 'pausiert');
  Z.neueBeratung(); Z.fortsetzen(id, { uid: 'uidA' });
  assert.equal(Z.seite2({ result: 'Anfrage' }).gezaehlt, false);
  await flushAll(Z);
  assert.equal(zeilen(db).length, 1); assert.equal(zeilen(db)[0].status, 'laufend');
});
test('9: Neu laden + Wiederherstellen – gleiche Zähl-ID, keine zweite Zählung', async () => {
  const store = memStore(); const db = fakeDb();
  const a = setup({ store, db }); const r = a.Z.seite2({ result: 'Anfrage', canvasStats: sit(8) });
  const snap = a.Z.aktiv(); // steht im Zwischenspeicher / gespeicherten Angebot
  const b = setup({ store, db }); // „Reload“: neues Modul, gleicher Speicher
  b.Z.fortsetzen(snap.id, snap); // „Laden“ im Wiederherstellungs-Banner
  assert.equal(b.Z.seite2({ result: 'Anfrage' }).gezaehlt, false);
  await flushAll(b.Z); const z = zeilen(db); assert.equal(z.length, 1); assert.equal(z[0].id, r.id); assert.equal(z[0].status, 'laufend');
});
test('9b: Neu laden ohne Wiederherstellen – alte Beratung bleibt gezählt (abgebrochen), neue Beratung zählt neu', async () => {
  const store = memStore(); const db = fakeDb();
  const a = setup({ store, db }); a.Z.seite2({ result: 'Anfrage' }); await flushAll(a.Z);
  const b = setup({ store, db });
  assert.equal(b.Z.aktiv(), null);
  assert.equal(b.Z.seite2({ result: 'Anfrage' }).gezaehlt, true);
  await flushAll(b.Z); const z = zeilen(db); assert.equal(z.length, 2); assert.equal(z.filter(x => x.status === 'abgebrochen').length, 1);
});
test('9c: nach Archivierung + Neuladen (Neustart) zählt die nächste Beratung', async () => {
  const store = memStore(); const db = fakeDb();
  const a = setup({ store, db }); a.Z.seite2({}); a.Z.abschluss({ result: 'Abschluss' }); await flushAll(a.Z);
  const b = setup({ store, db }); assert.equal(b.Z.seite2({}).gezaehlt, true);
  await flushAll(b.Z); const z = zeilen(db); assert.equal(z.length, 2); assert.equal(z.filter(x => x.status === 'abgeschlossen').length, 1);
});
test('10: Abbruch nach Seite 2 – Zählung bleibt erhalten', async () => {
  const { Z, db } = setup();
  Z.seite2({ result: 'Anfrage', canvasStats: sit(3) }); Z.neueBeratung(); await flushAll(Z);
  const z = zeilen(db); assert.equal(z.length, 1); assert.equal(z[0].status, 'abgebrochen');
});
test('11: Neue Beratung bis Seite 2 – neue Zählung', async () => {
  const { Z, db } = setup();
  const a = Z.seite2({ result: 'Anfrage' }); Z.abschluss({ result: 'Angebot' }); Z.neueBeratung();
  const b = Z.seite2({ result: 'Anfrage' });
  assert.equal(b.gezaehlt, true); assert.notEqual(a.id, b.id);
  await flushAll(Z); assert.equal(zeilen(db).length, 2);
});
test('12: Doppelklick auf „Weiter“ (synchron zweimal) – eine Zählung', async () => {
  const { Z, db } = setup();
  const r = [Z.seite2({}), Z.seite2({})];
  assert.deepEqual(r.map(x => x.gezaehlt), [true, false]);
  await Promise.all([Z.flush(), Z.flush(), Z.flush()]); await flushAll(Z);
  assert.equal(zeilen(db).length, 1);
});
test('13: Internet weg/zurück – Ereignis genau einmal zentral, Warteschlange überlebt Neustart', async () => {
  const store = memStore(); const db = fakeDb(); db.st.offline = true;
  const a = setup({ store, db }); const { id } = a.Z.seite2({ result: 'Anfrage', canvasStats: sit(8) });
  await a.Z.flush(); // Zeitlimit → bleibt in der Warteschlange
  assert.equal(a.Z.offenePatches().length, 1); assert.equal(a.Z.offeneZeilen('uidA').length, 1, 'lokal sofort sichtbar');
  db.st.offline = false;
  const b = setup({ store, db, t: a.time() + 3600000 }); // App neu gestartet, eine Stunde später, wieder online
  await flushAll(b.Z); await flushAll(b.Z);
  assert.equal(zeilen(db).length, 1); assert.equal(zeilen(db)[0].id, id); assert.equal(b.Z.offenePatches().length, 0);
});
test('13b: Fehler → Backoff, keine Endlosschleife; Nachtrag erzeugt nie einen Teil-Datensatz', async () => {
  const { Z, db, adv } = setup();
  Z.fortsetzen('ps2-fremdunbekannt0000', { uid: 'uidA' }); // Nachtrag ohne Anlage
  await Z.flush(); assert.equal(zeilen(db).length, 0, 'update() legt nichts an');
  const e = Z.offenePatches()[0]; assert.equal(e.fehler, 'not-found'); assert.ok(e.naechster > 0);
  db.st.fail = 'permission-denied'; Z.seite2({}); await Z.flush();
  assert.ok(Z.offenePatches().every(x => x.naechster > 0)); adv(1000); const w = db.st.writes; await Z.flush(); assert.equal(db.st.writes, w, 'wartet Backoff ab');
});
test('14+18: anderer Benutzer am Tablet / Kollegen-Beratung fortgesetzt – nie doppelt, nie fremde Zuordnung', async () => {
  const { Z, db } = setup();
  const a = Z.seite2({ result: 'Anfrage' }); await flushAll(Z);
  globalThis.__PS_USER_UID = 'uidB'; globalThis.__PS_PROFILE_NAME = 'Bernd Beispiel';
  try {
    const b = Z.seite2({ result: 'Anfrage' }); // Rest des Logins von A → neue Beratung für B
    assert.equal(b.gezaehlt, true); assert.notEqual(b.id, a.id);
    Z.neueBeratung(); Z.fortsetzen(a.id, { uid: 'uidA' }); // B setzt gespeichertes Angebot von A fort
    assert.equal(Z.seite2({}).gezaehlt, false); assert.equal(Z.abschluss({ result: 'Abschluss' }), a.id);
    await flushAll(Z);
    const z = zeilen(db); assert.equal(z.length, 2); assert.equal(z.find(x => x.id === a.id).userUid, 'uidA'); assert.equal(z.find(x => x.id === b.id).userUid, 'uidB');
  } finally { globalThis.__PS_USER_UID = 'uidA'; globalThis.__PS_PROFILE_NAME = 'Anna Archiv'; }
});
test('Altangebot ohne Zähl-ID (vor v5 pausiert) wird beim Fertigstellen einmal gezählt', async () => {
  const { Z, db } = setup();
  Z.fortsetzen('', {}); const id = Z.abschluss({ result: 'Angebot', canvasStats: sit(8) }); Z.abschluss({ result: 'Abschluss' });
  await flushAll(Z); const z = zeilen(db); assert.equal(z.length, 1); assert.equal(z[0].id, id); assert.equal(z[0].result, 'Abschluss');
});
test('Abschluss nach PDF: PDF stuft Ergebnis nie herab', async () => {
  const { Z, db } = setup();
  Z.seite2({ result: 'Anfrage' }); Z.abschluss({ result: 'Abschluss' }); Z.abschluss({ result: 'Angebot', _quelle: 'pdf' });
  await flushAll(Z); assert.equal(zeilen(db)[0].result, 'Abschluss');
});

test('16: Qualität 7 / 8 / 10 Kriterien (8-von-10-Regel)', () => {
  assert.equal(PSQualitaet.bewerte({ canvasStats: sit(7) }).status, 'nicht_bestanden');
  assert.equal(PSQualitaet.bewerte({ canvasStats: sit(8) }).status, 'bestanden');
  assert.equal(PSQualitaet.bewerte({ canvasStats: sit(10) }).status, 'bestanden');
  assert.equal(PSQualitaet.bewerte({ canvasStats: {} }).status, 'nicht_bewertbar');
  assert.equal(PSQualitaet.bewerte({}).status, 'nicht_bewertbar');
});
test('Qualität: leere/radierte Felder zählen nicht, Anbieter „o2“ zählt, Standardwerte zählen nicht', () => {
  const st = (n, tool) => Array.from({ length: n }, () => ({ tool, points: [{}, {}, {}] }));
  const cs = PSQualitaet.korrigiere({ sit_Hardware: { used: true } }, { sit_Hardware: [...st(3, 'pen'), ...st(3, 'eraser')], sit_Nutzung: st(3, 'pen') }, { Anbieter: 'o2', Kundenname: '  ', AgentName: 'Max', DateValue: '30.11.2026' });
  assert.equal(cs.sit_Hardware.used, false, 'radiert'); assert.equal(cs.sit_Nutzung.used, true); assert.equal(cs.sit_Anbieter.used, true); assert.equal(cs.sit_Kundenname.used, false);
  assert.equal(PSQualitaet.korrigiere({}, {}, { Haushalt: 'ab' }).sit_Haushalt.used, false);
  assert.equal(PSQualitaet.korrigiere({}, {}, { WeitereProdukte: 'DSL' }).sit_WeitereProdukte.used, true);
});

test('17: Zeiträume Europe/Berlin inkl. Sommer-/Winterzeit, Monats- und Jahreswechsel', () => {
  assert.equal(PSZeit.mitternacht('2026-03-29'), Date.parse('2026-03-28T23:00:00Z'), 'Tag der Umstellung auf Sommerzeit');
  assert.equal(PSZeit.mitternacht('2026-03-30'), Date.parse('2026-03-29T22:00:00Z'));
  assert.equal(PSZeit.mitternacht('2026-10-25'), Date.parse('2026-10-24T22:00:00Z'));
  assert.equal(PSZeit.mitternacht('2026-10-26'), Date.parse('2026-10-25T23:00:00Z'));
  assert.equal(PSZeit.ymd(Date.parse('2026-12-31T23:30:00Z')), '2027-01-01', 'Silvester 00:30 Berlin = neues Jahr');
  const now = Date.parse('2027-01-01T08:00:00Z');
  const h = PSZeit.zeitraum('heute', now); assert.equal(h.von, '2027-01-01'); assert.equal(h.vorher.von, '2026-12-31');
  const w = PSZeit.zeitraum('7', now); assert.equal(w.von, '2026-12-26'); assert.equal(w.vorher.von, '2026-12-19'); assert.equal(w.vorher.bis, '2026-12-25');
  const m = PSZeit.zeitraum('monat', Date.parse('2026-03-31T10:00:00Z')); assert.equal(m.von, '2026-03-01'); assert.equal(m.vorher.bis, '2026-02-28', 'Vormonat gekappt');
  const f = PSZeit.zeitraum('frei', now, '2026-12-10', '2026-12-01'); assert.equal(f.von, '2026-12-01'); assert.equal(f.tage, 10); assert.equal(f.vorher.bis, '2026-11-30');
  assert.equal(PSZeit.zeitraum('heute', Date.parse('2026-03-29T12:00:00Z')).end - PSZeit.zeitraum('heute', Date.parse('2026-03-29T12:00:00Z')).start, 23 * 3600000);
});
test('Auswertung: Quantität, Qualität, Tage ohne Beratung = keine 0 %, Altdaten gekennzeichnet', () => {
  const now = Date.parse('2026-11-30T15:00:00Z'); const z = PSZeit.zeitraum('7', now);
  const neu = (ts, n, extra = {}) => ({ id: 'ps2-' + ts + n, zv: 2, countedAt: Date.parse(ts), ts, status: 'abgeschlossen', canvasStats: sit(n), user: 'Anna', ...extra });
  const rows = [neu('2026-11-30T09:00:00Z', 8), neu('2026-11-30T10:00:00Z', 7), neu('2026-11-28T10:00:00Z', 10, { archiviert: true }),
    { id: 'alt1', ts: '2026-11-27T10:00:00Z', result: 'Abgebrochen', canvasStats: {}, user: 'Bernd' },
    neu('2026-11-20T10:00:00Z', 9), neu('2026-11-29T22:59:00Z', 8, { status: 'laufend', statusAt: Date.parse('2026-11-29T22:59:00Z') })];
  const A = PSAuswertung.auswerten(rows, z, { now });
  assert.equal(A.total, 5); assert.equal(A.vorher, 1); assert.equal(A.qualitaet.bestanden, 3); assert.equal(A.qualitaet.nicht, 1); assert.equal(A.qualitaet.nichtBewertbar, 1);
  assert.equal(A.qualitaet.quote, 60); assert.equal(A.altdaten, 1); assert.equal(A.status.archiviert, 1); assert.equal(A.status.abgebrochen, 2, 'Alt-Abbruch + >12 h laufend');
  const leer = A.verlauf.find(b => b.key === '2026-11-26'); assert.equal(leer.total, 0); assert.equal(leer.quote, null, 'kein 0 %');
  assert.equal(A.verlauf.find(b => b.key === '2026-11-29').total, 1, '23:59 Berlin bleibt am 29.');
  assert.equal(PSAuswertung.auswerten([], z).qualitaet.quote, null, 'leerer Zeitraum: keine künstlichen Werte');
  assert.equal(PSAuswertung.auswerten([{ ...rows[0], __lokal: true }, rows[0]], z).total, 1, 'lokal + zentral = einmal');
});

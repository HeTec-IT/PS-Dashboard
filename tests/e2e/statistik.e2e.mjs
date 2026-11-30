// Statistik v5 – Browser-Ende-zu-Ende gegen die ECHTE index.html (Chromium), synthetische Daten, Firebase-Testersatz.
// Prüft die einheitliche Zählerlogik über die echte Oberfläche (Klicks), Mehr-Tablet-Betrieb und die Vollbild-Statistik.
//   PS_BRAND=o2 PS_FILE=index.html node --test tests/e2e/statistik.e2e.mjs      (Hall: PS_FILE=index-neu.html)
//   PS_BRAND=telekom …  (im Telekom-Repo)          Screenshots: PS_SHOTS=/pfad
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { staticServer, BRANDS, PW, flows, launch, context, page } from './harness.mjs';

const ROOT = process.env.PS_REPO || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BRAND = process.env.PS_BRAND || 'o2';
const FILE = process.env.PS_FILE || 'index.html';
const SHOTS = process.env.PS_SHOTS || '';
const B = BRANDS[BRAND];
const SH = BRAND === 'telekom' ? 'telekom-crailsheim' : 'crailsheim';
const prof = (name, extra = {}) => ({ name, vorname: name.split(' ')[0], nachname: name.split(' ')[1], role: 'verkaeufer', active: true, status: 'approved', shopId: SH, ...extra });
const ACC = [['uidA', 'test.anna@hetec-gmbh.de', prof('Anna Archiv')], ['uidB', 'test.bernd@hetec-gmbh.de', prof('Bernd Beispiel')], ['uidAdm', 'test.admin@hetec-gmbh.de', prof('Ada Admin', { role: 'admin', shopId: '' })]];
// Altdaten (vor v5) für Kennzeichnung/Erhalt
const ALT = { id: 'analytics_alt_1', ts: new Date(Date.now() - 3 * 86400000).toISOString(), user: 'Anna Archiv', userUid: 'uidA', shop: 'Alt', shopId: SH, result: 'Angebot', canvasStats: {} };
const SEED = { accounts: ACC.map(([uid, email]) => ({ uid, email, password: PW })), docs: Object.assign(Object.fromEntries(ACC.map(([uid, email, p]) => [B.ns + '|users/' + uid, { ...p, email }])), { [B.ns + '|analytics/' + ALT.id]: ALT }) };
const EMAIL = Object.fromEntries(ACC.map(([uid, email]) => [uid, email]));

let srv, browser;
before(async () => { srv = await staticServer(ROOT); browser = await launch(); });
after(async () => { if (browser) await browser.close(); if (srv) await srv.close(); });
const fl = flows();
async function tablet() {
  const ctx = await context(browser, srv, BRAND, SEED, fl, B.archiveFlow);
  // installierte PWA (Vollbild) nachbilden: nur dort gibt es den Verlassen-Dialog mit „App pausieren“
  await ctx.addInitScript(() => { const mm = window.matchMedia.bind(window); window.matchMedia = q => /display-mode: standalone/.test(q) ? { matches: true, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; } } : mm(q); });
  const pg = await page(ctx); return { ctx, pg };
}
async function login(pg, uid) {
  await pg.goto(srv.url + '/' + FILE);
  await pg.waitForSelector('#ps-gate-email', { timeout: 30000 });
  await pg.fill('#ps-gate-email', EMAIL[uid]); await pg.fill('#ps-gate-pw', PW); await pg.click('#ps-gate-submit');
  await pg.waitForFunction(u => window.__PS_USER_UID === u && window.PSZaehler, uid, { timeout: 40000 });
  await pg.waitForTimeout(1500);
}
const backend = { docs: {} };
async function pull(pg) { const d = await pg.evaluate(() => firebase.__state().docs); Object.assign(backend.docs, d); }
async function push(pg) { await pg.evaluate(d => { const S = firebase.__state(); Object.assign(S.docs, d); try { localStorage.setItem('__fakefb', JSON.stringify(S)); } catch (e) {} }, backend.docs); }
const rows = pg => pg.evaluate(ns => { const d = firebase.__state().docs; return Object.keys(d).filter(k => k.startsWith(ns + '|analytics/')).map(k => d[k]); }, B.ns);
const neu = async pg => (await rows(pg)).filter(r => r.zv >= 2);
const flush = pg => pg.evaluate(async () => { for (let i = 0; i < 3; i++) await PSZaehler.flush(); });
const view = pg => pg.evaluate(() => window.__currentView);
// DOM-Klick (wie ein Tipp; die feste Fußleiste liegt im Testfenster teils außerhalb des Sichtbereichs)
async function tap(loc, n = 1) { await loc.waitFor({ state: 'attached', timeout: 5000 }); await loc.evaluate((b, k) => { for (let i = 0; i < k; i++) b.click(); }, n); }
async function clickText(pg, txt) { await tap(pg.locator('button:visible', { hasText: txt }).first()); }
/** Seite 1 so ausfüllen wie ein Mitarbeiter (Schnellauswahl) und Pflichtfelder setzen. */
async function seite1(pg, chips = 9) {
  const want = ['o2', 'iPhone', '< 10 GB', 'Kabel', 'Ja', 'Tablet', 'Streaming', 'Netflix', '< 1 J.'].slice(0, chips);
  for (const t of want) { try { await tap(pg.locator('button:visible', { hasText: new RegExp('^' + t.replace(/[.*+?^${}()|[\]\\<]/g, '\\$&') + '$') }).first()); } catch (e) {} }
  for (const t of ['Neukunde', 'Junge Leute']) { try { await clickText(pg, t); } catch (e) {} }
  try { await tap(pg.locator('button:visible', { hasText: /^Telekom$/ }).last()); } catch (e) {}
  await pg.waitForTimeout(200);
}
async function zumAngebot(pg, dbl) { const b = pg.locator('button:visible', { hasText: 'Zum Angebot' }).first(); await tap(b, dbl ? 2 : 1); await pg.waitForFunction(() => window.__currentView === 'offer', null, { timeout: 8000 }); }
async function zurueck(pg) { await tap(pg.locator('button:visible', { hasText: /^\s*Zurück\s*$/ }).last()); await pg.waitForFunction(() => window.__currentView === 'situation', null, { timeout: 8000 }); }

test(`Statistik v5 – Zählerlogik E2E – ${BRAND} ${FILE}`, { timeout: 900000 }, async t => {
  const T1 = await tablet();
  let erste;
  await t.test('1: Anwendung öffnen – keine Zählung', async () => {
    await login(T1.pg, 'uidA'); await flush(T1.pg);
    assert.equal((await neu(T1.pg)).length, 0);
    assert.deepEqual(T1.pg.errs, []);
  });
  await t.test('2: Seite 1 ausfüllen – keine Zählung', async () => {
    await seite1(T1.pg); await flush(T1.pg);
    assert.equal((await neu(T1.pg)).length, 0);
  });
  await t.test('3: Seite 2 erreichen – genau eine Zählung, sofort zentral', async () => {
    await zumAngebot(T1.pg); await flush(T1.pg);
    const r = await neu(T1.pg); assert.equal(r.length, 1); erste = r[0];
    assert.equal(erste.userUid, 'uidA'); assert.equal(erste.shopId, SH); assert.equal(erste.status, 'laufend'); assert.match(erste.id, /^ps2-/);
    assert.ok(!/Max|Mueller|@/.test(JSON.stringify(erste)), 'keine Kundendaten/E-Mail im Statistikdatensatz');
  });
  await t.test('4: mehrfach 1 ↔ 2 – weiterhin eine Zählung', async () => {
    for (let i = 0; i < 3; i++) { await zurueck(T1.pg); await zumAngebot(T1.pg); }
    await flush(T1.pg); assert.equal((await neu(T1.pg)).length, 1);
  });
  await t.test('5+6: Seite 3 / PDF (logQuote) – weiterhin eine Zählung', async () => {
    await T1.pg.evaluate(() => { try { window.__printResetView && window.__printResetView(); } catch (e) {} });
    // PDF-/Druck-Statistikpfad direkt wie beim Export auslösen (appendAnalyticsRow mit Quelle "pdf")
    await T1.pg.evaluate(() => appendAnalyticsRow({ result: 'Angebot', _quelle: 'pdf', canvasStats: {} }));
    await T1.pg.evaluate(() => appendAnalyticsRow({ result: 'Angebot', _quelle: 'pdf', canvasStats: {} }));
    await flush(T1.pg); const r = await neu(T1.pg); assert.equal(r.length, 1); assert.equal(r[0].id, erste.id);
  });
  await t.test('8: pausieren (App pausieren) + fortsetzen (Laden) – keine Doppelzählung', async () => {
    await T1.pg.mouse.click(640, 30); await T1.pg.waitForTimeout(1200);
    await T1.pg.evaluate(() => history.back());
    await T1.pg.waitForSelector('#ps-back-exit-confirmation', { state: 'visible', timeout: 8000 });
    await T1.pg.locator('#ps-back-exit-confirmation button', { hasText: 'App pausieren' }).click();
    await flush(T1.pg);
    assert.equal((await neu(T1.pg))[0].status, 'pausiert');
    await T1.pg.reload(); await T1.pg.waitForFunction(() => window.__PS_USER_UID === 'uidA' && window.PSZaehler, null, { timeout: 40000 });
    // bewusste Pause < 5 Min.: die App stellt die Beratung beim Start selbst wieder her
    await T1.pg.waitForFunction(() => window.PSZaehler && !!PSZaehler.aktiveId(), null, { timeout: 15000 }); await T1.pg.waitForTimeout(800);
    if ((await view(T1.pg)) !== 'offer') await zumAngebot(T1.pg);
    else { await zurueck(T1.pg); await zumAngebot(T1.pg); }
    await flush(T1.pg); const r = await neu(T1.pg);
    assert.equal(r.length, 1, 'weiterhin eine Zählung'); assert.equal(r[0].status, 'laufend');
  });
  await t.test('9+10: neu laden ohne Wiederherstellen – Zählung bleibt (abgebrochen), keine Doppelzählung', async () => {
    await T1.pg.evaluate(() => { window.__psIntentionalReload = true; }); await T1.pg.reload();
    await T1.pg.waitForFunction(() => window.__PS_USER_UID === 'uidA' && window.PSZaehler, null, { timeout: 40000 }); await T1.pg.waitForTimeout(1500);
    try { const x = T1.pg.locator('button:visible', { hasText: /^✕$/ }).first(); if (await x.count()) await x.click({ timeout: 1500 }); } catch (e) {}
    await flush(T1.pg); const r = await neu(T1.pg); assert.equal(r.length, 1); assert.equal(r[0].status, 'abgebrochen');
  });
  await t.test('11+12: neue Beratung bis Seite 2 (Doppelklick) – genau eine neue Zählung', async () => {
    await seite1(T1.pg, 5); await zumAngebot(T1.pg, true); await flush(T1.pg);
    assert.equal((await neu(T1.pg)).length, 2);
  });
  await t.test('7: Fertigstellen/Archiv-Ereignis – weiterhin dieselbe Zählung', async () => {
    const id = await T1.pg.evaluate(() => PSZaehler.aktiveId());
    await T1.pg.evaluate(() => { appendAnalyticsRow({ result: 'Abschluss', canvasStats: {} }); PSZaehler.linkArchiv('ar-test-1', 'key1'); PSZaehler.archivEreignis('ar-test-1', 'complete'); });
    await flush(T1.pg); const r = await neu(T1.pg); assert.equal(r.length, 2);
    const x = r.find(y => y.id === id); assert.equal(x.result, 'Abschluss'); assert.equal(x.archiviert, true); assert.equal(x.status, 'abgeschlossen');
  });
  await t.test('13: Internet weg → Zählung lokal gesichert → wieder online → genau einmal zentral', async () => {
    await T1.pg.evaluate(() => { const db = getStatsDb(); const coll = db.collection.bind(db); window.__off = true; db.collection = n => { const c = coll(n); if (n !== 'analytics') return c; const d0 = c.doc.bind(c); c.doc = id => { const d = d0(id); const s0 = d.set.bind(d), u0 = d.update.bind(d); d.set = (...a) => window.__off ? new Promise(() => {}) : s0(...a); d.update = (...a) => window.__off ? new Promise(() => {}) : u0(...a); return d; }; return c; }; });
    await T1.pg.evaluate(() => { try { document.querySelectorAll('button').forEach(b => {}); } catch (e) {} });
    // neue Beratung über die Oberfläche
    await T1.pg.evaluate(() => { PSZaehler.neueBeratung(); }); await zurueck(T1.pg); await seite1(T1.pg, 3); await zumAngebot(T1.pg);
    await T1.pg.waitForTimeout(300);
    assert.equal((await neu(T1.pg)).length, 2, 'offline: noch nicht zentral');
    assert.equal(await T1.pg.evaluate(() => PSZaehler.offeneZeilen(window.__PS_USER_UID).length), 1, 'lokal gezählt (Warteschlange)');
    await T1.pg.evaluate(() => { window.__off = false; });
    // automatische Wiederholung (Backoff + 20-s-Intervall der App) – ohne weiteres Zutun
    await T1.pg.waitForFunction(() => PSZaehler.offenePatches().length === 0, null, { timeout: 90000, polling: 1000 });
    assert.equal((await neu(T1.pg)).length, 3); assert.equal(await T1.pg.evaluate(() => PSZaehler.offenePatches().length), 0);
  });
  await t.test('14+15: zweites Tablet desselben Standorts – zentrale Daten, eigene Zählung', async () => {
    await pull(T1.pg);
    const T2 = await tablet(); await login(T2.pg, 'uidB'); await push(T2.pg);
    await seite1(T2.pg, 8); await zumAngebot(T2.pg); await flush(T2.pg);
    const r = await neu(T2.pg); assert.equal(r.length, 4); assert.equal(r.filter(x => x.userUid === 'uidB').length, 1);
    await pull(T2.pg); await T2.ctx.close();
  });
  await t.test('19+20: Statistik öffnen/schließen während laufender Beratung – Beratung unverändert, Altdaten erhalten und gekennzeichnet', async () => {
    const T3 = await tablet(); await login(T3.pg, 'uidAdm'); await push(T3.pg);
    await seite1(T3.pg, 4);
    const vorher = await T3.pg.evaluate(() => JSON.stringify(window.__psHasConsultationData && window.__psHasConsultationData()));
    await T3.pg.evaluate(() => { try { localStorage.setItem('tps_stats_pw', 'test-pin'); } catch (e) {} }); // Telekom: vorgeschaltete PIN (unverändert)
    await tap(T3.pg.locator('button[title*="Statistik"]').first());
    try { await T3.pg.waitForSelector('.ps-stv', { timeout: 2500 }); } catch (e) {
      const pin = T3.pg.locator('input[type="password"]:visible').first(); await pin.fill('test-pin'); await pin.press('Enter');
      await T3.pg.waitForSelector('.ps-stv', { timeout: 10000 });
    } await T3.pg.waitForFunction(() => !/wird geladen/.test(document.querySelector('.ps-stv').textContent), null, { timeout: 15000 });
    const txt = await T3.pg.locator('.ps-stv').textContent();
    assert.match(txt, /Durchgeführte Pencil Sellings/); assert.match(txt, /Altdaten: 1 /); assert.match(txt, /Beratungsqualität/);
    const big = await T3.pg.locator('.ps-stv-big').first().textContent(); assert.equal(big.trim(), '5', '4 neue + 1 Altdatensatz (letzte 30 Tage)');
    const w = await T3.pg.evaluate(() => ({ sw: document.querySelector('.ps-stv-body').scrollWidth, cw: document.querySelector('.ps-stv-body').clientWidth }));
    assert.ok(w.sw <= w.cw + 1, 'kein horizontaler Scrollbalken');
    for (const p of ['Heute', '7 Tage', 'Monat', '30 Tage']) await T3.pg.locator('.ps-stv-seg button', { hasText: p }).first().click();
    if (SHOTS) await T3.pg.screenshot({ path: path.join(SHOTS, `statistik-${BRAND}-quer.png`), fullPage: false });
    await T3.pg.setViewportSize({ width: 800, height: 1280 }); await T3.pg.waitForTimeout(400);
    const w2 = await T3.pg.evaluate(() => ({ sw: document.querySelector('.ps-stv-body').scrollWidth, cw: document.querySelector('.ps-stv-body').clientWidth }));
    assert.ok(w2.sw <= w2.cw + 1, 'Hochformat: kein horizontaler Scrollbalken');
    if (SHOTS) await T3.pg.screenshot({ path: path.join(SHOTS, `statistik-${BRAND}-hoch.png`), fullPage: false });
    await T3.pg.locator('.ps-stv-close').click(); await T3.pg.waitForSelector('.ps-stv', { state: 'detached' });
    const nachher = await T3.pg.evaluate(() => JSON.stringify(window.__psHasConsultationData && window.__psHasConsultationData()));
    assert.equal(nachher, vorher); assert.equal(await view(T3.pg), 'situation');
    const alt = (await rows(T3.pg)).find(r => r.id === ALT.id); assert.deepEqual(alt, ALT, 'Altdatensatz unverändert');
    assert.deepEqual(T3.pg.errs, []);
    await T3.ctx.close();
  });
  await t.test('18: Mitarbeiter sieht in „Meine Statistik“ nur eigene Beratungen', async () => {
    await T1.pg.evaluate(() => PSZaehler.flush());
    await T1.pg.locator('button[title*="Meine Statistik"]').first().click();
    await T1.pg.waitForSelector('.ps-stv'); await T1.pg.waitForFunction(() => !/wird geladen/.test(document.querySelector('.ps-stv').textContent), null, { timeout: 15000 });
    const big = await T1.pg.locator('.ps-stv-big').first().textContent();
    assert.equal(big.trim(), '4', 'A: 3 neue + 1 Altdatensatz; B nicht enthalten');
    assert.match(await T1.pg.locator('.ps-stv').textContent(), /Meine Beratungen/);
    await T1.pg.locator('.ps-stv-close').click();
    assert.deepEqual(T1.pg.errs, []);
  });
  await T1.ctx.close();
});

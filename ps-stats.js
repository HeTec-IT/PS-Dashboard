/*
 * Pencil Selling – Statistik v5 (o2 + Telekom, identische Datei in beiden Live-Repos)
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 *  1) PSZeit      – Zeitzone Europe/Berlin (Sommer-/Winterzeit), Zeiträume, Vergleichszeitraum
 *  2) PSQualitaet – Bedarfsermittlung: 10 Felder, bestanden ab 8 (bestehende Regel ≥ 75 %),
 *                   Feldregel = grüner Punkt auf Seite 1 (Text/Schnellauswahl ≥ 3 Zeichen bzw. ≥ 3 Netto-Stiftstriche,
 *                   „Anbieter“ ≥ 2) – radierte Striche zählen nicht mehr.
 *  3) PSZaehler   – EINHEITLICHE Zählerlogik: Ein Pencil Selling zählt genau einmal, beim ersten erfolgreichen Wechsel
 *                   von Seite 1 auf Seite 2. Eindeutige, pseudonyme Zähl-ID je Beratung (= Dokument-ID in "analytics"),
 *                   idempotente Schreibvorgänge (set merge auf dieselbe ID), dauerhafte Warteschlange (localStorage),
 *                   automatische Wiederholung (online, Sichtbarkeit, Intervall, Backoff). Status-/Abschluss-/Archiv-
 *                   Informationen aktualisieren denselben Datensatz und erzeugen NIE eine zweite Zählung.
 *  4) PSAuswertung – Kennzahlen, Verlauf, Feldqualität, Mitarbeiter, Altdaten
 *  5) PSStatistikVoll – bildschirmfüllende Statistik (React, ohne Build-Schritt)
 * Keine Kundendaten in "analytics" oder in Konsolenausgaben. Keine externen Dienste.
 */
(function (root) {
  'use strict';
  var ZV = 2; // Zählversion: Datensätze mit zv >= 2 folgen der neuen Zählerlogik; ohne zv = Altdaten
  var VERSION = '5.0.0';

  // ═════════════════════════════════════════ 1) Zeit (Europe/Berlin) ═════════════════════════════════════════
  var TZ = 'Europe/Berlin';
  var fmtCache = null;
  function parts(ms) {
    if (!fmtCache) {
      try { fmtCache = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }); }
      catch (e) { fmtCache = false; }
    }
    var d = new Date(ms);
    if (!fmtCache) return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds() };
    var o = {};
    fmtCache.formatToParts(d).forEach(function (p) { o[p.type] = p.value; });
    return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second };
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(ms) { var p = parts(ms); return p.y + '-' + pad(p.m) + '-' + pad(p.d); }
  function ymdParse(s) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? { y: +m[1], m: +m[2], d: +m[3] } : null; }
  /** Epoch-ms von 00:00 Uhr Berliner Zeit am Tag s (YYYY-MM-DD) – korrekt an Umstellungstagen. */
  function mitternacht(s) {
    var p = ymdParse(s); if (!p) return NaN;
    var guess = Date.UTC(p.y, p.m - 1, p.d, 0, 0, 0);
    for (var i = 0; i < 3; i++) {
      var q = parts(guess);
      var asUtc = Date.UTC(q.y, q.m - 1, q.d, q.h, q.mi, q.s);
      var diff = asUtc - Date.UTC(p.y, p.m - 1, p.d, 0, 0, 0);
      if (!diff) break;
      guess -= diff;
    }
    return guess;
  }
  function plusTage(s, n) { var p = ymdParse(s); var d = new Date(Date.UTC(p.y, p.m - 1, p.d + n)); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  function tageZwischen(a, b) { var pa = ymdParse(a), pb = ymdParse(b); return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000); }
  var MON = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
  function deDatum(s, mitJahr) { var p = ymdParse(s); return p ? pad(p.d) + '.' + pad(p.m) + '.' + (mitJahr ? p.y : '') : ''; }
  function deZeit(ms) { var p = parts(ms); return pad(p.d) + '.' + pad(p.m) + '.' + p.y + ', ' + pad(p.h) + ':' + pad(p.mi) + ' Uhr'; }
  /**
   * Zeitraum → { von, bis (YYYY-MM-DD, inkl.), start, end (ms, end exklusiv), tage, label, vorher: {start,end,von,bis,label} }
   * preset: 'heute' | '7' | '30' | 'monat' | 'frei'
   */
  function zeitraum(preset, now, freiVon, freiBis) {
    now = typeof now === 'number' ? now : Date.now();
    var heute = ymd(now), von, bis = heute, vVon, vBis, label;
    if (preset === 'heute') { von = heute; vVon = vBis = plusTage(heute, -1); label = 'Heute'; }
    else if (preset === '7' || preset === '30') {
      var n = +preset; von = plusTage(heute, -(n - 1)); vBis = plusTage(von, -1); vVon = plusTage(vBis, -(n - 1)); label = 'Letzte ' + n + ' Tage';
    } else if (preset === 'monat') {
      var p = ymdParse(heute); von = p.y + '-' + pad(p.m) + '-01';
      var tag = p.d; var vm = p.m === 1 ? 12 : p.m - 1, vy = p.m === 1 ? p.y - 1 : p.y;
      var vmTage = new Date(Date.UTC(vy, vm, 0)).getUTCDate();
      vVon = vy + '-' + pad(vm) + '-01'; vBis = vy + '-' + pad(vm) + '-' + pad(Math.min(tag, vmTage));
      label = MON[p.m - 1] + ' ' + p.y;
    } else {
      von = ymdParse(freiVon) ? freiVon : heute; bis = ymdParse(freiBis) ? freiBis : heute;
      if (bis < von) { var t = von; von = bis; bis = t; }
      var len = tageZwischen(von, bis) + 1; vBis = plusTage(von, -1); vVon = plusTage(vBis, -(len - 1));
      label = deDatum(von, true) + ' – ' + deDatum(bis, true);
    }
    var tage = tageZwischen(von, bis) + 1;
    return {
      preset: preset, von: von, bis: bis, start: mitternacht(von), end: mitternacht(plusTage(bis, 1)), tage: tage, label: label,
      vorher: { von: vVon, bis: vBis, start: mitternacht(vVon), end: mitternacht(plusTage(vBis, 1)), label: deDatum(vVon, true) + ' – ' + deDatum(vBis, true) }
    };
  }
  /** Zeitstempel aus allen vorkommenden Formaten (ISO-Text, ms, s, Firestore-Timestamp). NaN = unbekannt. */
  function zeitVon(v) {
    if (v == null || v === '') return NaN;
    if (typeof v === 'number') return v < 1e11 ? v * 1000 : v;
    if (typeof v === 'string') { var t = Date.parse(v); if (isFinite(t)) return t; var n = +v; return isFinite(n) && n > 0 ? zeitVon(n) : NaN; }
    if (typeof v.toMillis === 'function') { try { return v.toMillis(); } catch (e) { return NaN; } }
    if (typeof v.seconds === 'number') return v.seconds * 1000 + Math.floor((v.nanoseconds || 0) / 1e6);
    if (v instanceof Date) return v.getTime();
    return NaN;
  }
  var PSZeit = { TZ: TZ, ymd: ymd, mitternacht: mitternacht, plusTage: plusTage, tageZwischen: tageZwischen, zeitraum: zeitraum, zeitVon: zeitVon, deDatum: deDatum, deZeit: deZeit, parts: parts };

  // ═════════════════════════════════════════ 2) Qualität ═════════════════════════════════════════
  var FELDER = [
    { key: 'sit_Kundenname', id: 'Kundenname', label: 'Kundenname' },
    { key: 'sit_Rufnummer', id: 'Rufnummer', label: 'Rufnummer' },
    { key: 'sit_Anbieter', id: 'Anbieter', label: 'Anbieter' },
    { key: 'sit_Hardware', id: 'Hardware', label: 'Hardware' },
    { key: 'sit_Nutzung', id: 'Nutzung', label: 'Nutzung' },
    { key: 'sit_Haushalt', id: 'Haushalt', label: 'Haushalt' },
    { key: 'sit_WeitereProdukte', id: 'Weitere Produkte', label: 'Weitere Produkte' },
    { key: 'sit_Fernsehen', id: 'Fernsehen', label: 'Fernsehen' },
    { key: 'sit_WiFi', id: 'WiFi', label: 'Wi-Fi' },
    { key: 'sit_Gesamtkosten', id: 'Gesamtkosten', label: 'Gesamtkosten' }
  ];
  var REGEL = { min: 8, von: 10, ziel: 75 };
  function minLen(id) { return id === 'Anbieter' ? 2 : 3; }
  /** Netto-Stiftstriche wie der grüne Punkt auf Seite 1: Striche mit ≥ 3 Punkten, abzüglich Radierer-Striche. */
  function nettoStriche(strokes) {
    if (!Array.isArray(strokes)) return 0;
    var pen = 0, era = 0;
    strokes.forEach(function (s) { if (!s || !s.points || s.points.length < 3) return; if (s.tool === 'eraser') era++; else pen++; });
    return Math.max(0, pen - era);
  }
  function feldOk(id, text, strokes) {
    var t = String(text == null ? '' : text).trim();
    var m = minLen(id);
    return t.length >= m || nettoStriche(strokes) >= m;
  }
  /** Setzt canvasStats.sit_*.used exakt nach der sichtbaren Feldregel (Seite 1). textData muss Schnellauswahl enthalten. */
  function korrigiere(stats, drawnStrokes, textData) {
    stats = stats || {}; textData = textData || {}; drawnStrokes = drawnStrokes || {};
    FELDER.forEach(function (f) {
      var text = f.id === 'Weitere Produkte' ? (textData['Weitere Produkte'] != null && textData['Weitere Produkte'] !== '' ? textData['Weitere Produkte'] : textData.WeitereProdukte) : textData[f.id];
      var st = stats[f.key] || (stats[f.key] = { used: false, strokes: 0 });
      st.used = feldOk(f.id, text, drawnStrokes[f.key]);
    });
    return stats;
  }
  function hatFelder(cs) { if (!cs || typeof cs !== 'object') return false; for (var i = 0; i < FELDER.length; i++) if (cs[FELDER[i].key]) return true; return false; }
  /** → { status: 'bestanden'|'nicht_bestanden'|'nicht_bewertbar', n, felder } */
  function bewerte(row) {
    var cs = row && row.canvasStats;
    if (!hatFelder(cs)) return { status: 'nicht_bewertbar', n: 0, felder: {} };
    var n = 0, felder = {};
    FELDER.forEach(function (f) { var ok = !!(cs[f.key] && cs[f.key].used); felder[f.key] = ok; if (ok) n++; });
    return { status: n >= REGEL.min ? 'bestanden' : 'nicht_bestanden', n: n, felder: felder };
  }
  var PSQualitaet = { FELDER: FELDER, REGEL: REGEL, feldOk: feldOk, nettoStriche: nettoStriche, korrigiere: korrigiere, bewerte: bewerte };

  // ═════════════════════════════════════════ 3) Zähler ═════════════════════════════════════════
  var ABBRUCH_MS = 12 * 3600000; // laufend/pausiert ohne Abschluss nach 12 h = abgebrochen (nur Anzeige, keine Zählung)
  function zufall(n) {
    var a = 'abcdefghijklmnopqrstuvwxyz0123456789', out = '';
    try {
      var b = new Uint8Array(n); (root.crypto || {}).getRandomValues(b);
      for (var i = 0; i < n; i++) out += a[b[i] % 36];
      return out;
    } catch (e) { for (var j = 0; j < n; j++) out += a[Math.floor(Math.random() * 36)]; return out; }
  }
  function sauber(o) { // Firestore verträgt kein undefined
    if (Array.isArray(o)) return o.map(sauber);
    if (o && typeof o === 'object' && !(o instanceof Date) && typeof o.toMillis !== 'function') {
      var r = {}; Object.keys(o).forEach(function (k) { if (o[k] !== undefined && typeof o[k] !== 'function') r[k] = sauber(o[k]); }); return r;
    }
    return o;
  }
  var NIE_UEBERSCHREIBEN = ['ts', 'countedAt', 'user', 'userUid', 'shop', 'shopId', 'zv', 'id', 'brand', 'quelle'];
  var RANG = { offen: 0, Anfrage: 1, Angebot: 2, Abschluss: 3 };

  function createZaehler(o) {
    o = o || {};
    var brand = o.brand || 'o2';
    var store = o.storage || (function () { try { return root.localStorage; } catch (e) { return null; } })();
    var now = o.now || function () { return Date.now(); };
    var K_AKTIV = 'ps_zaehl_' + brand + '_aktiv_v1', K_OUT = 'ps_zaehl_' + brand + '_outbox_v1', K_ARCH = 'ps_zaehl_' + brand + '_archiv_v1';
    var getUid = o.getUid || function () { return String(root.__PS_USER_UID || ''); };
    var lauscher = [];
    function lese(k, d) { try { var v = JSON.parse(store.getItem(k) || 'null'); return v == null ? d : v; } catch (e) { return d; } }
    function schreibe(k, v) { try { if (v == null) store.removeItem(k); else store.setItem(k, JSON.stringify(v)); } catch (e) {} }
    function melde() { lauscher.slice().forEach(function (f) { try { f(); } catch (e) {} }); }

    function aktiv() { var a = lese(K_AKTIV, null); return a && a.id ? a : null; }
    function setAktiv(a) { schreibe(K_AKTIV, a); }
    // Seitenstart (Neuladen/App-Neustart): Eine Beratung gilt nur dann als fortgesetzt, wenn ihr Stand wiederhergestellt
    // wird (fortsetzen mit der gespeicherten Zähl-ID). Sonst ist es eine neue Beratung → neue Zählung erst auf Seite 2.
    // Eine nicht abgeschlossene, nicht wiederhergestellte Beratung bleibt gezählt (Status „abgebrochen“).
    (function seitenstart() {
      var a = aktiv(); if (!a) return;
      setAktiv(null);
      if (!a.final && !a.fremd && a.status !== 'abgebrochen') {
        var ob = outbox(); var e = ob[a.id] || { id: a.id, uid: a.uid, patch: {}, anlage: false, versuche: 0, naechster: 0, erstellt: now(), rev: 0 };
        e.patch.status = 'abgebrochen'; e.patch.statusAt = now(); e.rev++; ob[a.id] = e; schreibe(K_OUT, ob);
      }
    })();
    function outbox() { var x = lese(K_OUT, {}); return x && typeof x === 'object' ? x : {}; }
    function einreihen(id, uid, patch, istAnlage) {
      var ob = outbox();
      var e = ob[id] || { id: id, uid: uid, patch: {}, anlage: false, versuche: 0, naechster: 0, erstellt: now(), rev: 0 };
      var p = e.patch;
      Object.keys(patch).forEach(function (k) {
        if (!istAnlage && NIE_UEBERSCHREIBEN.indexOf(k) >= 0) return; // Zählzeitpunkt, Mitarbeiter, Standort bleiben unverändert
        p[k] = patch[k];
      });
      e.anlage = e.anlage || !!istAnlage; e.rev++; e.naechster = 0; e.uid = e.uid || uid;
      ob[id] = e; schreibe(K_OUT, ob);
      melde();
      planeFlush(50);
      return e;
    }
    function basisDaten(d, id, t) {
      var uid = getUid();
      var prof = String(root.__PS_PROFILE_NAME || '').trim();
      var shop = (o.getShop && o.getShop()) || {};
      return sauber({
        id: id, zv: ZV, brand: brand, quelle: 'seite2',
        ts: new Date(t).toISOString(), countedAt: t,
        user: prof || d.user || '–', userUid: uid,
        shop: shop.name || d.shop || '', shopId: shop.id || d.shopId || '',
        appVersion: String(root.APP_VERSION || ''),
        status: 'laufend', statusAt: t
      });
    }
    function inhalt(d) {
      var r = {};
      ['result', 'canvasStats', 'beratungsId', 'exempt', 'skipReasonText', 'dslProvider', 'dslBedarf', 'durationMin'].forEach(function (k) { if (d && d[k] !== undefined) r[k] = d[k]; });
      if (r.canvasStats) { var b = bewerte(r); r.qualFelder = b.n; r.qualOk = b.status === 'bestanden'; }
      return sauber(r);
    }

    /** Erfolgreicher Wechsel Seite 1 → Seite 2. Zählt nur, wenn für diese Beratung noch keine Zähl-ID existiert. */
    function seite2(d) {
      d = d || {};
      var uid = getUid();
      var a = aktiv();
      var t = now();
      if (a && a.uid && uid && a.uid !== uid && !a.fremd) { a = null; } // Rest eines anderen Logins → neue Beratung
      if (a && a.fremd) return { gezaehlt: false, id: a.id }; // Beratung eines Kollegen fortgesetzt: bereits gezählt, nie doppelt
      if (a) {
        // erneuter Wechsel 1→2 derselben Beratung: keine Zählung, nur Qualität/Ergebnis aktualisieren
        var upd = inhalt(d);
        if (a.final) { delete upd.result; } else { upd.status = 'laufend'; upd.statusAt = t; a.status = 'laufend'; setAktiv(a); }
        einreihen(a.id, a.uid, upd, false);
        return { gezaehlt: false, id: a.id };
      }
      var id = 'ps2-' + zufall(20);
      a = { id: id, uid: uid, countedAt: t, status: 'laufend', final: false, result: d.result || '' };
      setAktiv(a); // VOR dem Schreiben gesichert → Doppeltipp/Reload kann keine zweite ID erzeugen
      var row = Object.assign(basisDaten(d, id, t), inhalt(d));
      einreihen(id, uid, row, true);
      return { gezaehlt: true, id: id };
    }
    /** Ergebnis/Abschluss (Angebot, Abschluss, Parken, PDF). Erzeugt nur dann einen Datensatz, wenn die Beratung
     *  in einer Vorversion Seite 2 erreicht hat und noch keine Zähl-ID besitzt (z. B. gespeichertes Altangebot). */
    function abschluss(d, opt) {
      d = d || {}; opt = opt || {};
      var quelle = opt.quelle || d._quelle || 'final';
      var uid = getUid(); var t = now(); var a = aktiv();
      if (a && a.uid && uid && a.uid !== uid && !a.fremd) a = null;
      if (a && a.fremd) return a.id; // Kollegen-Beratung: gehört (und zählt) beim ursprünglichen Mitarbeiter
      if (a && a.final && quelle === 'pdf') return a.id; // PDF/Drucken nach dem Fertigstellen: nichts ändern
      var upd = inhalt(d);
      if (quelle === 'pdf') {
        // PDF/Drucken: Ergebnis + Qualität aktualisieren, Status bleibt (Beratung kann weiterlaufen/pausiert werden)
        if (!a) return abschluss(d, { quelle: 'pdf-ohne-seite2' });
        if (a.fremd) return a.id;
        if (upd.result && RANG[upd.result] != null && RANG[a.result] != null && RANG[upd.result] < RANG[a.result]) delete upd.result;
        upd.pdfAt = t; if (upd.result) { a.result = upd.result; setAktiv(a); }
        einreihen(a.id, a.uid, upd, false);
        return a.id;
      }
      upd.status = 'abgeschlossen'; upd.statusAt = t; upd.finishedAt = t; upd.abschlussQuelle = quelle;
      if (!a) {
        var id = 'ps2-' + zufall(20);
        a = { id: id, uid: uid, countedAt: t, status: 'abgeschlossen', final: true, result: upd.result || '' };
        setAktiv(a);
        var row = Object.assign(basisDaten(d, id, t), upd, { quelle: 'abschluss-ohne-seite2' });
        einreihen(id, uid, row, true);
        return id;
      }
      a.final = true; a.status = 'abgeschlossen'; if (upd.result) a.result = upd.result; setAktiv(a);
      einreihen(a.id, a.uid, upd, false);
      return a.id;
    }
    function status(st, id) {
      var a = aktiv(); var t = now();
      if (!id) { if (!a) return null; id = a.id; }
      if (a && a.id === id) {
        if (a.fremd) return id;
        if (a.final && st !== 'abgeschlossen') return id; // abgeschlossene Beratung bleibt abgeschlossen
        a.status = st; setAktiv(a);
        einreihen(id, a.uid, { status: st, statusAt: t }, false);
      } else {
        einreihen(id, getUid(), { status: st, statusAt: t }, false);
      }
      return id;
    }
    /** Neue Beratung (Zurücksetzen): eine gezählte, nicht abgeschlossene Beratung gilt als abgebrochen – bleibt gezählt. */
    function neueBeratung() {
      var a = aktiv();
      if (a && !a.final && !a.fremd && a.status !== 'abgebrochen') einreihen(a.id, a.uid, { status: 'abgebrochen', statusAt: now() }, false);
      setAktiv(null);
    }
    /** Gespeicherte/zwischengespeicherte Beratung wird fortgesetzt (keine Zählung). id leer = Altstand ohne Zähl-ID. */
    function fortsetzen(id, info) {
      var a = aktiv(); var uid = getUid();
      if (a && a.id === id) { if (!a.final && !a.fremd && a.status !== 'laufend') { a.status = 'laufend'; setAktiv(a); einreihen(id, a.uid, { status: 'laufend', statusAt: now() }, false); } return id; }
      if (a && !a.final && !a.fremd) einreihen(a.id, a.uid, { status: 'abgebrochen', statusAt: now() }, false);
      if (!id) { setAktiv(null); return null; }
      info = info || {};
      var fin = !!info.final;
      var owner = info.uid || uid;
      var fremd = !!(owner && uid && owner !== uid);
      setAktiv({ id: id, uid: owner, countedAt: info.countedAt || 0, status: fin ? 'abgeschlossen' : 'laufend', final: fin, fremd: fremd, result: info.result || '' });
      if (!fin && !fremd) einreihen(id, owner, { status: 'laufend', statusAt: now() }, false);
      return id;
    }
    function aktivInfo() { var a = aktiv(); return a ? { id: a.id, uid: a.uid, countedAt: a.countedAt, final: !!a.final, fremd: !!a.fremd, result: a.result || '' } : null; }
    // ── Archiv-Verknüpfung (ohne Kundendaten) ──
    function linkArchiv(archiveId, fileKey) {
      var a = aktiv(); if (!a || !archiveId || a.fremd) return;
      var m = lese(K_ARCH, {}); var t = now();
      Object.keys(m).forEach(function (k) { if (t - (m[k].t || 0) > 45 * 86400000) delete m[k]; });
      m[archiveId] = { z: a.id, uid: a.uid, t: t }; schreibe(K_ARCH, m);
      var p = { archivStatus: 'uebergeben', archivAt: t };
      if (fileKey) p.archivKey = String(fileKey).slice(0, 80);
      einreihen(a.id, a.uid, p, false);
    }
    function archivEreignis(archiveId, typ) {
      var m = lese(K_ARCH, {}); var e = m[archiveId]; if (!e) return false;
      var p = typ === 'complete' ? { archiviert: true, archivStatus: 'archiviert', archiviertAt: now() } : typ === 'failed' ? { archivStatus: 'fehlgeschlagen' } : typ === 'verified' ? { archivStatus: 'abgelegt' } : null;
      if (!p) return false;
      einreihen(e.z, e.uid, p, false);
      return true;
    }

    // ── Übertragung ──
    var laeuft = null, timer = null;
    function planeFlush(ms) { if (timer) return; timer = setTimeout(function () { timer = null; flush().catch(function () {}); }, ms || 0); }
    function mitZeitlimit(p, ms) { var t; return Promise.race([p, new Promise(function (_, rej) { t = setTimeout(function () { rej(Object.assign(new Error('timeout'), { code: 'timeout' })); }, ms); })]).then(function (v) { clearTimeout(t); return v; }, function (e) { clearTimeout(t); throw e; }); }
    function flush() {
      if (laeuft) return laeuft;
      laeuft = (function () {
        var uid = getUid(); var db = null;
        try { db = o.getDb ? o.getDb() : null; } catch (e) { db = null; }
        var ob = outbox(); var ids = Object.keys(ob);
        if (!ids.length || !uid || !db) return Promise.resolve({ gesendet: 0, offen: ids.length });
        var t = now(), gesendet = 0;
        var alt = ids.filter(function (id) { var e = ob[id]; return e && !e.anlage && t - (e.erstellt || t) > 14 * 86400000 && (e.versuche || 0) >= 5; });
        if (alt.length) { alt.forEach(function (id) { delete ob[id]; }); schreibe(K_OUT, ob); } // nur Status-Nachträge, nie Zählungen
        var reihe = Object.keys(ob).filter(function (id) { var e = ob[id]; return e && e.uid === uid && (e.naechster || 0) <= t; });
        return reihe.reduce(function (p, id) {
          return p.then(function () {
            var e = outbox()[id]; if (!e) return;
            var rev = e.rev;
            var doc = Object.assign({}, e.patch, { syncedAt: now() });
            if (e.anlage) doc.userUid = e.uid; // Eigentümer immer mitsenden (Regeln/Zuordnung)
            var ref = db.collection('analytics').doc(id);
            // Anlage: set(merge) – idempotent (gleiche ID = gleicher Datensatz). Nachträge: update() – legt NIE einen
            // unvollständigen Datensatz an; existiert er (noch) nicht, wird später erneut versucht.
            var w = e.anlage ? ref.set(sauber(doc), { merge: true }) : ref.update(sauber(doc));
            return mitZeitlimit(w, o.timeoutMs || 10000).then(function () {
              var ob2 = outbox(); var cur = ob2[id];
              if (cur && cur.rev === rev) delete ob2[id];
              else if (cur) { cur.anlage = false; cur.versuche = 0; cur.naechster = 0; } // während der Übertragung geändert → Rest erneut senden
              schreibe(K_OUT, ob2); gesendet++;
            }, function (err) {
              var ob2 = outbox(); var cur = ob2[id]; if (!cur) return;
              cur.versuche = (cur.versuche || 0) + 1;
              cur.fehler = String(err && (err.code || err.message) || 'fehler').slice(0, 60);
              var basis = cur.fehler === 'permission-denied' ? 15 * 60000 : cur.fehler === 'not-found' ? 60000 : 15000;
              cur.naechster = now() + Math.min(basis * Math.pow(2, Math.min(cur.versuche - 1, 6)), 6 * 3600000);
              schreibe(K_OUT, ob2);
            });
          });
        }, Promise.resolve()).then(function () { melde(); return { gesendet: gesendet, offen: Object.keys(outbox()).length }; });
      })().then(function (r) { laeuft = null; return r; }, function (e) { laeuft = null; throw e; });
      return laeuft;
    }
    function offeneZeilen(uid) {
      var ob = outbox(); var out = [];
      Object.keys(ob).forEach(function (id) { var e = ob[id]; if (e && e.anlage && (!uid || e.uid === uid)) out.push(Object.assign({}, e.patch, { id: id, __lokal: true })); });
      return out;
    }
    function offenePatches() { var ob = outbox(); return Object.keys(ob).map(function (id) { return ob[id]; }); }
    function start() {
      if (!root.addEventListener) return;
      root.addEventListener('online', function () { planeFlush(300); });
      try { root.document.addEventListener('visibilitychange', function () { if (root.document.visibilityState === 'visible') planeFlush(500); }); } catch (e) {}
      setInterval(function () { if (Object.keys(outbox()).length) planeFlush(0); }, 20000);
      setTimeout(function () { planeFlush(0); }, 3000);
    }
    return {
      brand: brand, seite2: seite2, abschluss: abschluss, status: status, neueBeratung: neueBeratung, fortsetzen: fortsetzen,
      aktiv: aktivInfo, aktiveId: function () { var a = aktiv(); return a ? a.id : ''; },
      linkArchiv: linkArchiv, archivEreignis: archivEreignis, flush: flush, offeneZeilen: offeneZeilen, offenePatches: offenePatches,
      beobachte: function (f) { lauscher.push(f); return function () { lauscher = lauscher.filter(function (x) { return x !== f; }); }; },
      start: start, _keys: { aktiv: K_AKTIV, outbox: K_OUT, archiv: K_ARCH }
    };
  }

  // ═════════════════════════════════════════ 4) Auswertung ═════════════════════════════════════════
  function zeilenZeit(r) { var t = zeitVon(r && r.countedAt); if (!isFinite(t)) t = zeitVon(r && r.ts); return t; }
  function istNeu(r) { return !!r && Number(r.zv) >= ZV; }
  /** Beratungsstatus (Anzeige). → { status: 'laufend'|'pausiert'|'abgeschlossen'|'abgebrochen', archiviert } */
  function statusVon(r, now) {
    now = typeof now === 'number' ? now : Date.now();
    var arch = !!(r && (r.archiviert === true || r.archivStatus === 'archiviert'));
    if (!istNeu(r)) return { status: r && r.result === 'Abgebrochen' ? 'abgebrochen' : 'abgeschlossen', archiviert: arch };
    var s = r.status || 'laufend';
    if ((s === 'laufend' || s === 'pausiert') && now - (zeitVon(r.statusAt) || zeilenZeit(r)) > ABBRUCH_MS) s = 'abgebrochen';
    if (['laufend', 'pausiert', 'abgeschlossen', 'abgebrochen'].indexOf(s) < 0) s = 'laufend';
    return { status: s, archiviert: arch };
  }
  function eindeutig(rows) { // gleiche Dokument-ID nur einmal (lokale Warteschlange + Server)
    var m = new Map();
    (rows || []).forEach(function (r) { if (!r) return; var k = r.id || r.__id || (r.ts + '|' + r.userUid + '|' + r.user); var alt = m.get(k); if (!alt || (alt.__lokal && !r.__lokal)) m.set(k, alt && alt.__lokal && !r.__lokal ? Object.assign({}, alt, r, { __lokal: false }) : r); });
    return Array.from(m.values());
  }
  function nameVon(r) { var s = String(r && r.user || '').trim(); return !s || s === 'Max Mustermann' || /^unknown$/i.test(s) || s === 'Unbekannt' ? '–' : s; }
  function bucketArt(tage) { return tage <= 31 ? 'tag' : tage <= 120 ? 'woche' : 'monat'; }
  function wochenStart(s) { var p = ymdParse(s); var wd = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay(); return plusTage(s, -((wd + 6) % 7)); }
  function bucketKey(s, art) { return art === 'tag' ? s : art === 'woche' ? wochenStart(s) : s.slice(0, 7) + '-01'; }
  function bucketLabel(k, art) { var p = ymdParse(k); return art === 'monat' ? MON[p.m - 1] + ' ' + String(p.y).slice(2) : pad(p.d) + '.' + pad(p.m) + '.'; }
  function moeglicheDoppel(alt) {
    var by = {}; var n = 0;
    alt.forEach(function (r) { var k = (r.userUid || nameVon(r)); (by[k] = by[k] || []).push(r); });
    Object.keys(by).forEach(function (k) {
      var l = by[k].map(function (r) { return { t: zeilenZeit(r), f: JSON.stringify(bewerte(r).felder) }; }).sort(function (a, b) { return a.t - b.t; });
      for (var i = 1; i < l.length; i++) if (l[i].t - l[i - 1].t < 10 * 60000 && l[i].f === l[i - 1].f) n++;
    });
    return n;
  }
  /**
   * rows: alle sichtbaren Zeilen (bereits nach Standort/Mitarbeiter gefiltert); z: zeitraum()
   * → Kennzahlen für Karten, Diagramme, Feldqualität, Mitarbeiter
   */
  function auswerten(rows, z, opt) {
    opt = opt || {}; var now = opt.now || Date.now();
    rows = eindeutig(rows);
    var imZ = [], vorher = 0;
    rows.forEach(function (r) { var t = zeilenZeit(r); if (!isFinite(t)) return; if (t >= z.start && t < z.end) imZ.push(r); else if (t >= z.vorher.start && t < z.vorher.end) vorher++; });
    var q = { bestanden: 0, nicht: 0, nichtBewertbar: 0 };
    var st = { durchgefuehrt: imZ.length, abgeschlossen: 0, archiviert: 0, pausiert: 0, laufend: 0, abgebrochen: 0 };
    var felder = FELDER.map(function (f) { return { key: f.key, label: f.label, ok: 0, von: 0 }; });
    var art = bucketArt(z.tage); var buckets = {}; var mit = {}; var alt = []; var lokal = 0; var uebersprungen = 0;
    var k0 = bucketKey(z.von, art);
    for (var k = k0; k <= z.bis; k = art === 'tag' ? plusTage(k, 1) : art === 'woche' ? plusTage(k, 7) : bucketKey(plusTage(k, 32), 'monat')) buckets[k] = { key: k, label: bucketLabel(k, art), total: 0, bestanden: 0, bewertbar: 0 };
    imZ.forEach(function (r) {
      var b = bewerte(r); var s = statusVon(r, now);
      if (b.status === 'bestanden') q.bestanden++; else if (b.status === 'nicht_bestanden') q.nicht++; else q.nichtBewertbar++;
      st[s.status]++; if (s.archiviert) st.archiviert++;
      if (!istNeu(r)) alt.push(r);
      if (r.__lokal) lokal++;
      var cs = r.canvasStats || {}; if (r.skipReasonText || (cs.skip_reason && cs.skip_reason.used)) uebersprungen++;
      if (b.status !== 'nicht_bewertbar') felder.forEach(function (f) { f.von++; if (b.felder[f.key]) f.ok++; });
      var bk = buckets[bucketKey(ymd(zeilenZeit(r)), art)];
      if (bk) { bk.total++; if (b.status === 'bestanden') bk.bestanden++; if (b.status !== 'nicht_bewertbar') bk.bewertbar++; }
      var nm = nameVon(r); var m = mit[nm] || (mit[nm] = { name: nm, total: 0, bestanden: 0, shop: r.shop || '' }); m.total++; if (b.status === 'bestanden') m.bestanden++;
    });
    var total = imZ.length;
    return {
      total: total, vorher: vorher, delta: total - vorher, deltaPct: vorher ? Math.round((total - vorher) / vorher * 100) : null,
      qualitaet: { bestanden: q.bestanden, nicht: q.nicht, nichtBewertbar: q.nichtBewertbar, quote: total ? Math.round(q.bestanden / total * 100) : null, ziel: REGEL.ziel },
      status: st, uebersprungen: uebersprungen,
      verlauf: Object.keys(buckets).sort().map(function (k) { var b = buckets[k]; b.quote = b.total ? Math.round(b.bestanden / b.total * 100) : null; return b; }), bucketArt: art,
      felder: felder.map(function (f) { f.quote = f.von ? Math.round(f.ok / f.von * 100) : null; return f; }),
      mitarbeiter: Object.keys(mit).map(function (k) { var m = mit[k]; m.quote = m.total ? Math.round(m.bestanden / m.total * 100) : null; return m; }).sort(function (a, b) { return b.total - a.total; }),
      altdaten: alt.length, moeglicheDoppel: moeglicheDoppel(alt), lokal: lokal, zeilen: imZ
    };
  }
  var PSAuswertung = { auswerten: auswerten, statusVon: statusVon, zeilenZeit: zeilenZeit, istNeu: istNeu, eindeutig: eindeutig, nameVon: nameVon, ABBRUCH_MS: ABBRUCH_MS };

  // ═════════════════════════════════════════ 5) Oberfläche ═════════════════════════════════════════
  var STYLE_ID = 'ps-stv-style';
  function css(akzent) {
    return '' +
      '.ps-stv{position:fixed;inset:0;z-index:2147483000;background:#f6f7f9;color:#0f172a;font-family:Inter,"Segoe UI",system-ui,-apple-system,Roboto,sans-serif;display:flex;flex-direction:column;overflow:hidden;-webkit-text-size-adjust:100%}' +
      '.ps-stv *{box-sizing:border-box}' +
      '.ps-stv-top{display:flex;align-items:center;gap:12px;padding:calc(10px + env(safe-area-inset-top)) 18px 10px;background:#fff;border-bottom:1px solid #e5e7eb;flex-shrink:0}' +
      '.ps-stv-mark{width:10px;height:28px;border-radius:3px;background:' + akzent + '}' +
      '.ps-stv-title{font-size:19px;font-weight:800;letter-spacing:-.01em}.ps-stv-sub{font-size:12.5px;color:#64748b;font-weight:600}' +
      '.ps-stv-close{margin-left:auto;min-height:48px;padding:0 18px;border-radius:12px;border:1px solid #d1d5db;background:#fff;font-size:15px;font-weight:700;color:#0f172a;cursor:pointer;display:flex;align-items:center;gap:8px}' +
      '.ps-stv-body{flex:1;overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;padding:16px 18px calc(28px + env(safe-area-inset-bottom))}' +
      '.ps-stv-wrap{max-width:1360px;margin:0 auto;display:flex;flex-direction:column;gap:14px}' +
      '.ps-stv-filter{display:flex;flex-wrap:wrap;gap:10px;align-items:center}' +
      '.ps-stv-seg{display:flex;flex-wrap:wrap;background:#e9ecf1;border-radius:12px;padding:3px;gap:2px}' +
      '.ps-stv-seg button{min-height:44px;padding:0 14px;border:0;border-radius:10px;background:transparent;font-size:14px;font-weight:700;color:#334155;cursor:pointer}' +
      '.ps-stv-seg button[aria-pressed=true]{background:#fff;color:#0f172a;box-shadow:0 1px 2px rgba(15,23,42,.12)}' +
      '.ps-stv-sel,.ps-stv-date,.ps-stv-in{min-height:44px;border:1px solid #d1d5db;border-radius:10px;background:#fff;padding:0 12px;font-size:14px;font-weight:600;color:#0f172a;max-width:100%}' +
      '.ps-stv-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}' +
      '.ps-stv-card{background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:16px;min-width:0}' +
      '.ps-stv-lbl{font-size:12px;font-weight:800;color:#64748b;text-transform:uppercase;letter-spacing:.05em}' +
      '.ps-stv-big{font-size:44px;line-height:1.05;font-weight:800;letter-spacing:-.02em;margin-top:6px;font-variant-numeric:tabular-nums}' +
      '.ps-stv-meta{font-size:13px;color:#475569;font-weight:600;margin-top:6px;line-height:1.45}' +
      '.ps-stv-up{color:#15803d}.ps-stv-down{color:#b45309}' +
      '.ps-stv-grid2{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px}' +
      '.ps-stv-h{font-size:15px;font-weight:800;margin:0 0 2px}.ps-stv-hs{font-size:12.5px;color:#64748b;font-weight:600;margin-bottom:10px}' +
      '.ps-stv-leg{display:flex;gap:14px;flex-wrap:wrap;font-size:12.5px;color:#334155;font-weight:600;margin-bottom:6px}' +
      '.ps-stv-sw{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px}' +
      '.ps-stv-tip{min-height:22px;font-size:13px;font-weight:700;color:#0f172a;margin-bottom:4px}' +
      '.ps-stv-row{display:flex;align-items:center;gap:10px;padding:7px 0;font-size:13.5px}' +
      '.ps-stv-bar{flex:1;height:10px;background:#eef1f5;border-radius:5px;overflow:hidden;position:relative}' +
      '.ps-stv-bar>i{position:absolute;left:0;top:0;bottom:0;border-radius:5px}' +
      '.ps-stv-tbl{width:100%;border-collapse:collapse;font-size:13.5px}.ps-stv-tbl th{text-align:left;font-size:11.5px;color:#64748b;text-transform:uppercase;letter-spacing:.04em;padding:8px 6px;border-bottom:1px solid #e5e7eb}' +
      '.ps-stv-tbl td{padding:10px 6px;border-bottom:1px solid #f1f5f9;vertical-align:middle;overflow-wrap:anywhere}' +
      '.ps-stv-pill{display:inline-block;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:700;white-space:nowrap}' +
      '.ps-stv-ok{background:#dcfce7;color:#166534}.ps-stv-warn{background:#fef3c7;color:#92400e}.ps-stv-bad{background:#fee2e2;color:#991b1b}.ps-stv-neu{background:#f1f5f9;color:#475569}' +
      '.ps-stv-btn{min-height:44px;padding:0 14px;border-radius:10px;border:1px solid #d1d5db;background:#fff;font-size:14px;font-weight:700;color:#0f172a;cursor:pointer}' +
      '.ps-stv-note{font-size:12.5px;color:#475569;background:#fff;border:1px solid #e5e7eb;border-left:4px solid #94a3b8;border-radius:10px;padding:10px 12px;line-height:1.5}' +
      '.ps-stv-statl{display:grid;grid-template-columns:1fr auto;gap:2px 10px;margin-top:8px;font-size:14px;font-weight:600}.ps-stv-statl b{font-variant-numeric:tabular-nums;text-align:right}' +
      '.ps-stv-arch{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr) minmax(0,1fr) auto auto auto;gap:6px 10px;align-items:center;padding:10px 0;border-bottom:1px solid #f1f5f9;font-size:13.5px}' +
      '@media (max-width:1100px){.ps-stv-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}' +
      '@media (max-width:860px){.ps-stv-grid2{grid-template-columns:minmax(0,1fr)}.ps-stv-arch{grid-template-columns:minmax(0,1fr) auto}.ps-stv-arch .ps-stv-hide{display:none}}' +
      '@media (max-width:520px){.ps-stv-kpis{grid-template-columns:minmax(0,1fr)}.ps-stv-big{font-size:38px}}';
  }
  var FARBEN = {
    o2: { akzent: '#0019A5', voll: '#1D3FBF', hell: '#7B93F0' },
    telekom: { akzent: '#E20074', voll: '#B0005E', hell: '#EE6FAE' }
  };
  var GUT = '#15803d', WARN = '#b45309', INK = '#0f172a', MUTED = '#64748b', GRID = '#e5e7eb';

  function PSStatistikVoll(props) {
    var React = root.React, h = React.createElement, useState = React.useState, useEffect = React.useEffect, useMemo = React.useMemo;
    var api = props.api || {};
    var brand = props.brand || 'o2';
    var F = FARBEN[brand] || FARBEN.o2;
    var istAdmin = !!props.isAdmin;
    var istLeitung = !istAdmin && !!props.isLeitung;
    var mitarbeiterModus = !!props.employeeMode && !istAdmin;
    var s1 = useState('30'), preset = s1[0], setPreset = s1[1];
    var s2 = useState(PSZeit.plusTage(PSZeit.ymd(Date.now()), -13)), freiVon = s2[0], setFreiVon = s2[1];
    var s3 = useState(PSZeit.ymd(Date.now())), freiBis = s3[0], setFreiBis = s3[1];
    var s4 = useState({ laden: true, rows: [], fehler: '', umfang: '' }), daten = s4[0], setDaten = s4[1];
    var s5 = useState(istAdmin ? '__alle__' : (props.shopId || '__alle__')), shopF = s5[0], setShopF = s5[1];
    var s6 = useState('__alle__'), mitF = s6[0], setMitF = s6[1];
    var s7 = useState({ laden: true, liste: [], jobs: null, fehler: '' }), arch = s7[0], setArch = s7[1];
    var s8 = useState(''), suche = s8[0], setSuche = s8[1];
    var s9 = useState(mitarbeiterModus ? 'meine' : 'standort'), archUmfang = s9[0], setArchUmfang = s9[1];
    var s10 = useState(null), tipQ = s10[0], setTipQ = s10[1];
    var s11 = useState(null), tipL = s11[0], setTipL = s11[1];
    var s12 = useState(0), tick = s12[0], setTick = s12[1];
    var s13 = useState(null), viewer = s13[0], setViewer = s13[1];
    var s14 = useState(20), zeigeArch = s14[0], setZeigeArch = s14[1];

    useEffect(function () {
      if (!root.document.getElementById(STYLE_ID)) { var st = root.document.createElement('style'); st.id = STYLE_ID; root.document.head.appendChild(st); }
      root.document.getElementById(STYLE_ID).textContent = css(F.akzent);
      var onKey = function (e) { if (e.key === 'Escape') props.onClose && props.onClose(); };
      root.addEventListener('keydown', onKey);
      return function () { root.removeEventListener('keydown', onKey); };
    }, []);
    // Daten laden (zentral) + lokale, noch nicht übertragene Zählungen dieses Tablets
    useEffect(function () {
      var aus = false;
      setDaten(function (d) { return Object.assign({}, d, { laden: true }); });
      Promise.resolve().then(function () { return api.ladeZeilen ? api.ladeZeilen({ admin: istAdmin, leitung: istLeitung }) : { rows: [] }; }).then(function (r) {
        if (aus) return;
        var rows = (r && r.rows) || [];
        try { var Z = root.PSZaehler; if (Z) rows = rows.concat(Z.offeneZeilen(String(root.__PS_USER_UID || ''))); } catch (e) {}
        setDaten({ laden: false, rows: rows, fehler: r && r.fehler || '', umfang: r && r.umfang || '' });
      }, function () { if (!aus) setDaten({ laden: false, rows: [], fehler: 'Statistik konnte nicht geladen werden.', umfang: '' }); });
      return function () { aus = true; };
    }, [tick]);
    useEffect(function () {
      var Z = root.PSZaehler; if (!Z || !Z.beobachte) return;
      var t = null;
      return Z.beobachte(function () { clearTimeout(t); t = setTimeout(function () { setDaten(function (d) { if (d.laden) return d; var server = d.rows.filter(function (x) { return !x.__lokal; }); return Object.assign({}, d, { rows: server.concat(Z.offeneZeilen(String(root.__PS_USER_UID || ''))) }); }); }, 400); });
    }, []);
    var z = useMemo(function () { return PSZeit.zeitraum(preset, Date.now(), freiVon, freiBis); }, [preset, freiVon, freiBis, tick]);
    // Archivdaten
    useEffect(function () {
      var aus = false;
      setArch(function (a) { return Object.assign({}, a, { laden: true }); });
      Promise.resolve().then(function () { return api.ladeArchiv ? api.ladeArchiv({ umfang: archUmfang, shopId: shopF === '__alle__' ? '' : shopF, seit: z.vorher.start, admin: istAdmin }) : null; }).then(function (r) {
        if (!aus) setArch({ laden: false, liste: (r && r.liste) || [], jobs: r && r.jobs || null, fehler: (r && r.fehler) || '' });
      }, function () { if (!aus) setArch({ laden: false, liste: [], jobs: null, fehler: 'Archiv konnte nicht geladen werden.' }); });
      return function () { aus = true; };
    }, [archUmfang, shopF, z.vorher.start, tick]);

    var shops = useMemo(function () {
      var m = {}; (props.shops || []).forEach(function (s) { m[s.id] = s.name; });
      daten.rows.forEach(function (r) { if (r.shopId && !m[r.shopId]) m[r.shopId] = r.shop || r.shopId; });
      return Object.keys(m).map(function (k) { return { id: k, name: m[k] }; }).sort(function (a, b) { return a.name.localeCompare(b.name, 'de'); });
    }, [daten.rows]);
    var sichtbar = useMemo(function () {
      return daten.rows.filter(function (r) {
        if (shopF !== '__alle__' && (istAdmin || istLeitung) && String(r.shopId || '') !== shopF) return false;
        if (mitF !== '__alle__' && nameVon(r) !== mitF) return false;
        return true;
      });
    }, [daten.rows, shopF, mitF]);
    var mitListe = useMemo(function () { var s = {}; daten.rows.forEach(function (r) { if (shopF === '__alle__' || String(r.shopId || '') === shopF) s[nameVon(r)] = 1; }); delete s['–']; return Object.keys(s).sort(function (a, b) { return a.localeCompare(b, 'de'); }); }, [daten.rows, shopF]);
    var A = useMemo(function () { return auswerten(sichtbar, z); }, [sichtbar, z]);

    // Qualität der archivierten Beratung (Verknüpfung über pseudonymen Archivschlüssel, nur bei sichtbaren Statistikzeilen)
    var archQ = useMemo(function () {
      var m = {}; daten.rows.forEach(function (r) { if (r.archivKey) m[r.archivKey] = r; });
      return arch.liste.map(function (e) { var r = e.fileKey && m[e.fileKey]; return r ? Object.assign({}, e, { qualitaet: bewerte(r).status }) : e; });
    }, [arch.liste, daten.rows]);
    // Archiv-Kennzahlen im gewählten Zeitraum
    var archZ = useMemo(function () {
      var liste = archQ.filter(function (e) { return e.ts >= z.start && e.ts < z.end; });
      if (mitF !== '__alle__') liste = liste.filter(function (e) { return e.agent === mitF; });
      var bestaetigt = liste.filter(function (e) { return e.status === 'archiviert'; }).length;
      var offen = liste.filter(function (e) { return e.status === 'offen' || e.status === 'abgelegt'; }).length;
      var fehl = liste.filter(function (e) { return e.status === 'fehlgeschlagen'; }).length;
      var unbekannt = liste.length - bestaetigt - offen - fehl;
      var pruefbar = liste.length - unbekannt; // Quote nur über Einträge mit bekanntem Status (nichts wird als Fehler unterstellt)
      return { gesamt: liste.length, pruefbar: pruefbar, bestaetigt: bestaetigt, offen: offen, fehl: fehl, unbekannt: unbekannt, quote: pruefbar ? Math.round(bestaetigt / pruefbar * 100) : null };
    }, [archQ, z, mitF]);

    var fmt = function (n) { return n == null ? '–' : String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); };
    var umfangText = istAdmin ? (shopF === '__alle__' ? 'Alle Standorte' : (shops.find(function (s) { return s.id === shopF; }) || {}).name || shopF) : istLeitung ? 'Standort ' + (props.shopName || '') : 'Meine Beratungen';
    if (mitF !== '__alle__') umfangText += ' · ' + mitF;

    // ── Bausteine ──
    function seg(val, set, opts) { return h('div', { className: 'ps-stv-seg', role: 'group' }, opts.map(function (o) { return h('button', { key: o[0], type: 'button', 'aria-pressed': val === o[0], onClick: function () { set(o[0]); } }, o[1]); })); }
    function karteMenge() {
      var d = A.delta, cls = d > 0 ? 'ps-stv-up' : d < 0 ? 'ps-stv-down' : '';
      return h('div', { className: 'ps-stv-card' },
        h('div', { className: 'ps-stv-lbl' }, 'Durchgeführte Pencil Sellings'),
        h('div', { className: 'ps-stv-big' }, fmt(A.total)),
        h('div', { className: 'ps-stv-meta' }, h('span', { className: cls }, (d > 0 ? '▲ +' : d < 0 ? '▼ ' : '± ') + fmt(d) + (A.deltaPct != null ? ' (' + (A.deltaPct > 0 ? '+' : '') + A.deltaPct + ' %)' : '')), ' ggü. ' + z.vorher.label + ' (' + fmt(A.vorher) + ')'),
        h('div', { className: 'ps-stv-meta', style: { color: MUTED } }, z.label + ' · gezählt beim Wechsel auf Seite 2'));
    }
    function karteQualitaet() {
      var qq = A.qualitaet, ok = qq.quote != null && qq.quote >= qq.ziel;
      var farbe = qq.quote == null ? MUTED : ok ? GUT : WARN;
      return h('div', { className: 'ps-stv-card' },
        h('div', { className: 'ps-stv-lbl' }, 'Beratungsqualität'),
        h('div', { className: 'ps-stv-big', style: { color: farbe } }, qq.quote == null ? '–' : qq.quote + ' %'),
        h('div', { style: { position: 'relative', height: '12px', background: '#eef1f5', borderRadius: '6px', marginTop: '10px' }, 'aria-label': 'Qualitätsquote im Vergleich zum Ziel 75 %' },
          h('div', { style: { position: 'absolute', left: 0, top: 0, bottom: 0, width: Math.min(100, qq.quote || 0) + '%', background: farbe, borderRadius: '6px' } }),
          h('div', { style: { position: 'absolute', left: qq.ziel + '%', top: '-4px', bottom: '-4px', width: '2px', background: INK } })),
        h('div', { className: 'ps-stv-meta' }, (qq.quote == null ? 'Keine Beratungen' : ok ? '✓ Ziel 75 % erreicht' : '! Ziel 75 % nicht erreicht')),
        h('div', { className: 'ps-stv-statl' },
          h('span', null, '✓ Bestanden (≥ 8 von 10)'), h('b', null, fmt(qq.bestanden)),
          h('span', null, '✗ Nicht bestanden'), h('b', null, fmt(qq.nicht)),
          qq.nichtBewertbar ? h('span', { style: { color: MUTED } }, '○ Nicht bewertbar') : null, qq.nichtBewertbar ? h('b', { style: { color: MUTED } }, fmt(qq.nichtBewertbar)) : null));
    }
    function karteArchiv() {
      return h('div', { className: 'ps-stv-card' },
        h('div', { className: 'ps-stv-lbl' }, 'Archivierte Beratungen'),
        h('div', { className: 'ps-stv-big' }, arch.laden ? '…' : fmt(archZ.bestaetigt)),
        h('div', { className: 'ps-stv-meta' }, !archZ.gesamt ? 'Keine Archivierungen im Zeitraum' : archZ.quote == null ? fmt(archZ.gesamt) + ' übergeben – Bestätigung von hier nicht prüfbar' : 'Archivierungsquote ' + archZ.quote + ' % (' + fmt(archZ.bestaetigt) + ' von ' + fmt(archZ.pruefbar) + ' mit bekanntem Status)'),
        h('div', { className: 'ps-stv-statl' },
          h('span', null, '◷ Offen / Bestätigung ausstehend'), h('b', null, fmt(archZ.offen)),
          h('span', { style: { color: archZ.fehl ? '#991b1b' : undefined } }, '✗ Fehlgeschlagen'), h('b', { style: { color: archZ.fehl ? '#991b1b' : undefined } }, fmt(archZ.fehl)),
          archZ.unbekannt ? h('span', { style: { color: MUTED } }, '○ Status nicht einsehbar') : null, archZ.unbekannt ? h('b', { style: { color: MUTED } }, fmt(archZ.unbekannt)) : null),
        arch.fehler ? h('div', { className: 'ps-stv-meta', style: { color: WARN } }, arch.fehler) : null);
    }
    function karteStatus() {
      var s = A.status;
      var zeile = function (l, n, hint) { return [h('span', { key: l, title: hint || '' }, l), h('b', { key: l + 'n' }, fmt(n))]; };
      return h('div', { className: 'ps-stv-card' },
        h('div', { className: 'ps-stv-lbl' }, 'Beratungsstatus'),
        h('div', { className: 'ps-stv-statl', style: { marginTop: '12px', rowGap: '8px', fontSize: '15px' } },
          zeile('Durchgeführt', s.durchgefuehrt), zeile('Abgeschlossen', s.abgeschlossen), zeile('Archiviert', s.archiviert),
          zeile('Pausiert / läuft', s.pausiert + s.laufend), zeile('Abgebrochen', s.abgebrochen, 'Seite 2 erreicht, nicht fertiggestellt – bleibt gezählt')),
        h('div', { className: 'ps-stv-meta', style: { color: MUTED, fontSize: '12px' } }, 'Status ändert die Anzahl nie.'));
    }
    function diagrammMenge() {
      var V = A.verlauf; var W = 640, H = 220, L = 34, R = 8, T = 10, B = 26;
      var max = Math.max(1, Math.max.apply(null, V.map(function (b) { return b.total; })));
      var step = max <= 5 ? 1 : max <= 12 ? 2 : Math.ceil(max / 5 / 5) * 5;
      var top = Math.ceil(max / step) * step; var ih = H - T - B, iw = W - L - R;
      var bw = iw / Math.max(1, V.length); var gap = Math.min(6, bw * 0.25);
      var ticks = []; for (var y = 0; y <= top; y += step) ticks.push(y);
      var labJede = Math.ceil(V.length / 10);
      var sel = tipQ != null ? V[tipQ] : null;
      return h('div', { className: 'ps-stv-card' },
        h('div', { className: 'ps-stv-h' }, 'Quantitätsentwicklung'),
        h('div', { className: 'ps-stv-hs' }, 'Pencil Sellings je ' + (A.bucketArt === 'tag' ? 'Tag' : A.bucketArt === 'woche' ? 'Woche' : 'Monat') + ' · davon qualitativ bestanden'),
        h('div', { className: 'ps-stv-leg' }, h('span', null, h('i', { className: 'ps-stv-sw', style: { background: F.voll } }), 'Bestanden'), h('span', null, h('i', { className: 'ps-stv-sw', style: { background: F.hell } }), 'Weitere Beratungen')),
        h('div', { className: 'ps-stv-tip' }, sel ? (A.bucketArt === 'woche' ? 'Woche ab ' : '') + sel.label + ': ' + sel.total + ' Pencil Selling' + (sel.total === 1 ? '' : 's') + ', davon ' + sel.bestanden + ' bestanden' : 'Balken antippen für Werte'),
        h('svg', { viewBox: '0 0 ' + W + ' ' + H, width: '100%', role: 'img', 'aria-label': 'Balkendiagramm Pencil Sellings je Zeitabschnitt', style: { display: 'block', touchAction: 'manipulation' } },
          ticks.map(function (t) { var yy = T + ih - t / top * ih; return h('g', { key: 't' + t }, h('line', { x1: L, x2: W - R, y1: yy, y2: yy, stroke: GRID, strokeWidth: 1 }), h('text', { x: L - 6, y: yy + 4, textAnchor: 'end', fontSize: 11, fill: MUTED }, t)); }),
          V.map(function (b, i) {
            var x = L + i * bw + gap / 2, w = Math.max(1, bw - gap);
            var hT = b.total / top * ih, hB = b.bestanden / top * ih;
            var r = Math.min(4, w / 2);
            var path = function (y0, hh, rund) { if (hh <= 0) return null; var y1 = y0 - hh; var rr = rund ? Math.min(r, hh) : 0; return 'M' + x + ',' + y0 + 'V' + (y1 + rr) + (rr ? 'Q' + x + ',' + y1 + ' ' + (x + rr) + ',' + y1 : '') + 'H' + (x + w - rr) + (rr ? 'Q' + (x + w) + ',' + y1 + ' ' + (x + w) + ',' + (y1 + rr) : '') + 'V' + y0 + 'Z'; };
            var base = T + ih;
            var rest = hT - hB;
            return h('g', { key: b.key, onClick: function () { setTipQ(tipQ === i ? null : i); }, style: { cursor: 'pointer' } },
              h('rect', { x: L + i * bw, y: T, width: bw, height: ih, fill: tipQ === i ? 'rgba(15,23,42,.05)' : 'transparent' }),
              hB > 0 ? h('path', { d: path(base, hB, rest <= 0), fill: F.voll }) : null,
              rest > 0 ? h('path', { d: path(base - hB - (hB > 0 ? 2 : 0), Math.max(0, rest - (hB > 0 ? 2 : 0)), true), fill: F.hell }) : null,
              (i % labJede === 0) ? h('text', { x: x + w / 2, y: H - 8, textAnchor: 'middle', fontSize: 11, fill: MUTED }, b.label) : null);
          })));
    }
    function diagrammQualitaet() {
      var V = A.verlauf; var W = 640, H = 220, L = 38, R = 10, T = 12, B = 26; var ih = H - T - B, iw = W - L - R;
      var x = function (i) { return L + (V.length <= 1 ? iw / 2 : i * iw / (V.length - 1)); };
      var y = function (v) { return T + ih - v / 100 * ih; };
      var segs = [], cur = [];
      V.forEach(function (b, i) { if (b.quote == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push([x(i), y(b.quote), i]); });
      if (cur.length) segs.push(cur);
      var labJede = Math.ceil(V.length / 10);
      var sel = tipL != null ? V[tipL] : null;
      return h('div', { className: 'ps-stv-card' },
        h('div', { className: 'ps-stv-h' }, 'Qualitätsentwicklung'),
        h('div', { className: 'ps-stv-hs' }, 'Anteil bestandener Beratungen · Ziel 75 % · Abschnitte ohne Beratung bleiben leer'),
        h('div', { className: 'ps-stv-leg' }, h('span', null, h('i', { className: 'ps-stv-sw', style: { background: INK } }), 'Qualitätsquote'), h('span', null, h('i', { className: 'ps-stv-sw', style: { background: GUT } }), 'Ziel 75 %')),
        h('div', { className: 'ps-stv-tip' }, sel ? (sel.quote == null ? sel.label + ': keine Beratung' : (A.bucketArt === 'woche' ? 'Woche ab ' : '') + sel.label + ': ' + sel.quote + ' % (' + sel.bestanden + ' von ' + sel.total + ' bestanden)') : 'Punkt antippen für Werte'),
        h('svg', { viewBox: '0 0 ' + W + ' ' + H, width: '100%', role: 'img', 'aria-label': 'Liniendiagramm Qualitätsquote', style: { display: 'block', touchAction: 'manipulation' } },
          [0, 25, 50, 75, 100].map(function (t) { return h('g', { key: 'g' + t }, h('line', { x1: L, x2: W - R, y1: y(t), y2: y(t), stroke: t === 75 ? GUT : GRID, strokeWidth: t === 75 ? 2 : 1, strokeDasharray: t === 75 ? '6 4' : null }), h('text', { x: L - 6, y: y(t) + 4, textAnchor: 'end', fontSize: 11, fill: t === 75 ? GUT : MUTED, fontWeight: t === 75 ? 700 : 400 }, t + '%')); }),
          segs.map(function (s, k) { return s.length > 1 ? h('polyline', { key: 'l' + k, points: s.map(function (p) { return p[0] + ',' + p[1]; }).join(' '), fill: 'none', stroke: INK, strokeWidth: 2, strokeLinejoin: 'round' }) : null; }),
          V.map(function (b, i) {
            return h('g', { key: b.key, onClick: function () { setTipL(tipL === i ? null : i); }, style: { cursor: 'pointer' } },
              h('rect', { x: x(i) - Math.max(8, iw / V.length / 2), y: T, width: Math.max(16, iw / V.length), height: ih, fill: tipL === i ? 'rgba(15,23,42,.05)' : 'transparent' }),
              b.quote != null ? h('circle', { cx: x(i), cy: y(b.quote), r: tipL === i ? 6 : 4.5, fill: b.quote >= 75 ? GUT : WARN, stroke: '#fff', strokeWidth: 2 }) : null,
              (i % labJede === 0) ? h('text', { x: x(i), y: H - 8, textAnchor: 'middle', fontSize: 11, fill: MUTED }, b.label) : null);
          })));
    }
    function diagrammFelder() {
      var fl = A.felder.slice().sort(function (a, b) { return (a.quote == null ? 101 : a.quote) - (b.quote == null ? 101 : b.quote); });
      var von = fl.length ? fl[0].von : 0;
      return h('div', { className: 'ps-stv-card' },
        h('div', { className: 'ps-stv-h' }, 'Bedarfsermittlung je Feld'),
        h('div', { className: 'ps-stv-hs' }, 'Wie oft das Feld auf Seite 1 ausgefüllt wurde (' + fmt(von) + ' bewertbare Beratungen) · schwächste zuerst'),
        von ? fl.map(function (f) {
          var c = f.quote >= 75 ? GUT : WARN;
          return h('div', { className: 'ps-stv-row', key: f.key },
            h('div', { style: { width: '140px', flexShrink: 0, fontWeight: 600 } }, f.label),
            h('div', { className: 'ps-stv-bar' }, h('i', { style: { width: (f.quote || 0) + '%', background: c } })),
            h('div', { style: { width: '108px', textAlign: 'right', fontVariantNumeric: 'tabular-nums', fontWeight: 700 } }, f.quote + ' %', h('span', { style: { color: MUTED, fontWeight: 600 } }, ' · ' + f.ok + '/' + f.von)));
        }) : h('div', { className: 'ps-stv-meta' }, 'Keine bewertbaren Beratungen im Zeitraum.'));
    }
    function tabelleMitarbeiter() {
      if (mitarbeiterModus || A.mitarbeiter.length < 1 || mitF !== '__alle__') return null;
      return h('div', { className: 'ps-stv-card' },
        h('div', { className: 'ps-stv-h' }, 'Mitarbeiter'), h('div', { className: 'ps-stv-hs' }, 'Anzahl und Qualität im Zeitraum · antippen zum Filtern'),
        h('table', { className: 'ps-stv-tbl' }, h('thead', null, h('tr', null, h('th', null, 'Mitarbeiter'), h('th', { style: { textAlign: 'right' } }, 'Pencil Sellings'), h('th', { style: { textAlign: 'right' } }, 'Qualität'))),
          h('tbody', null, A.mitarbeiter.map(function (m) {
            return h('tr', { key: m.name, onClick: function () { if (m.name !== '–') setMitF(m.name); }, style: { cursor: 'pointer' } },
              h('td', { style: { fontWeight: 700 } }, m.name), h('td', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, fmt(m.total)),
              h('td', { style: { textAlign: 'right' } }, h('span', { className: 'ps-stv-pill ' + (m.quote >= 75 ? 'ps-stv-ok' : 'ps-stv-warn') }, m.quote + ' %')));
          }))));
    }
    var ARCH_ST = { archiviert: ['Archiviert ✓', 'ps-stv-ok'], abgelegt: ['In SharePoint – Prüfung', 'ps-stv-warn'], offen: ['Bestätigung ausstehend', 'ps-stv-warn'], fehlgeschlagen: ['Fehlgeschlagen', 'ps-stv-bad'], unbekannt: ['Übergeben – nicht bestätigt', 'ps-stv-neu'] };
    function archivListe() {
      var q = String(suche || '').trim().toLowerCase(); var qd = q.replace(/\D/g, '');
      var l = archQ.slice().sort(function (a, b) { return b.ts - a.ts; });
      if (mitF !== '__alle__') l = l.filter(function (e) { return e.agent === mitF; });
      if (q) l = l.filter(function (e) { return String(e.kunde || '').toLowerCase().indexOf(q) >= 0 || (qd.length >= 3 && String(e.ruf || '').replace(/\D/g, '').indexOf(qd) >= 0); });
      var shopName = function (id) { var s = shops.find(function (x) { return x.id === id; }); return s ? s.name : id || '–'; };
      return h('div', { className: 'ps-stv-card' },
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center', justifyContent: 'space-between' } },
          h('div', null, h('div', { className: 'ps-stv-h' }, 'Letzte archivierte Pencil Sellings'), h('div', { className: 'ps-stv-hs', style: { marginBottom: 0 } }, 'Neueste zuerst · „Archiviert ✓“ nur nach bestätigter Ablage in SharePoint')),
          h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            !istAdmin ? seg(archUmfang, setArchUmfang, [['meine', 'Meine'], ['standort', 'Standort']]) : null,
            h('input', { className: 'ps-stv-in', type: 'search', placeholder: 'Kundenname oder Rufnummer', value: suche, onChange: function (e) { setSuche(e.target.value); }, style: { minWidth: '220px' } }))),
        arch.laden ? h('div', { className: 'ps-stv-meta' }, 'Archiv wird geladen …') :
          !l.length ? h('div', { className: 'ps-stv-meta' }, q ? 'Kein Treffer.' : 'Keine Archivierungen vorhanden.') :
            h('div', { style: { marginTop: '6px' } }, l.slice(0, zeigeArch).map(function (e) {
              var st = ARCH_ST[e.status] || ARCH_ST.unbekannt;
              return h('div', { className: 'ps-stv-arch', key: e.fileName },
                h('div', { style: { minWidth: 0 } }, h('div', { style: { fontWeight: 800 } }, e.kunde || '(ohne Namen)'), h('div', { style: { color: MUTED, fontSize: '12.5px' } }, (e.ruf || 'ohne Nummer') + ' · ' + (e.typ === 'abschluss' ? 'Abschluss' : 'Angebot'))),
                h('div', { className: 'ps-stv-hide', style: { minWidth: 0 } }, h('div', { style: { fontWeight: 600 } }, e.agent || '–'), h('div', { style: { color: MUTED, fontSize: '12.5px' } }, shopName(e.shopId))),
                h('div', { className: 'ps-stv-hide', style: { color: '#334155', fontSize: '12.5px', fontWeight: 600 } }, PSZeit.deZeit(e.ts)),
                h('div', { className: 'ps-stv-hide' }, e.qualitaet ? h('span', { className: 'ps-stv-pill ' + (e.qualitaet === 'bestanden' ? 'ps-stv-ok' : e.qualitaet === 'nicht_bestanden' ? 'ps-stv-warn' : 'ps-stv-neu') }, e.qualitaet === 'bestanden' ? 'Qualität ✓' : e.qualitaet === 'nicht_bestanden' ? 'Qualität ✗' : 'nicht bewertbar') : h('span', { style: { color: MUTED, fontSize: '12px' } }, 'Qualität –')),
                h('span', { className: 'ps-stv-pill ' + st[1] }, st[0]),
                api.oeffnen ? h('button', { type: 'button', className: 'ps-stv-btn', onClick: function () { api.oeffnen(e, setViewer); } }, 'Öffnen') : null);
            }), l.length > zeigeArch ? h('button', { type: 'button', className: 'ps-stv-btn', style: { marginTop: '10px', width: '100%' }, onClick: function () { setZeigeArch(zeigeArch + 30); } }, 'Weitere anzeigen (' + (l.length - zeigeArch) + ')') : null));
    }

    var hinweise = [];
    if (daten.fehler) hinweise.push(h('div', { key: 'f', className: 'ps-stv-note', style: { borderLeftColor: WARN } }, daten.fehler));
    if (A.lokal) hinweise.push(h('div', { key: 'l', className: 'ps-stv-note' }, A.lokal + ' Beratung' + (A.lokal === 1 ? ' ist' : 'en sind') + ' auf diesem Tablet bereits gezählt, aber noch nicht zentral gespeichert (keine Verbindung). Die Übertragung wird automatisch wiederholt.'));
    if (A.altdaten) hinweise.push(h('div', { key: 'a', className: 'ps-stv-note' }, 'Altdaten: ' + A.altdaten + ' von ' + A.total + ' Beratungen stammen aus der Zeit vor der einheitlichen Zählung (bis ' + (props.stichtag || 'Version 5') + ') und sind nur eingeschränkt vergleichbar' + (A.moeglicheDoppel ? ' – darunter ' + A.moeglicheDoppel + ' mögliche Doppelzählung' + (A.moeglicheDoppel === 1 ? '' : 'en') + ' (gleicher Mitarbeiter, gleiche Angaben, < 10 Min. Abstand; nicht korrigiert)' : '') + '.'));
    if (daten.umfang) hinweise.push(h('div', { key: 'u', className: 'ps-stv-note' }, daten.umfang));

    var oben = h('div', { className: 'ps-stv-top' },
      h('div', { className: 'ps-stv-mark' }),
      h('div', { style: { minWidth: 0 } }, h('div', { className: 'ps-stv-title' }, 'Statistik'), h('div', { className: 'ps-stv-sub' }, umfangText + ' · ' + z.label)),
      h('button', { type: 'button', className: 'ps-stv-close', onClick: props.onClose, 'aria-label': 'Statistik schließen und zur Beratung zurückkehren' }, '✕ Zurück zur Beratung'));
    var filter = h('div', { className: 'ps-stv-filter' },
      seg(preset, setPreset, [['heute', 'Heute'], ['7', '7 Tage'], ['30', '30 Tage'], ['monat', 'Monat'], ['frei', 'Zeitraum']]),
      preset === 'frei' ? h('input', { className: 'ps-stv-date', type: 'date', value: freiVon, max: freiBis, onChange: function (e) { if (e.target.value) setFreiVon(e.target.value); }, 'aria-label': 'Startdatum' }) : null,
      preset === 'frei' ? h('input', { className: 'ps-stv-date', type: 'date', value: freiBis, min: freiVon, onChange: function (e) { if (e.target.value) setFreiBis(e.target.value); }, 'aria-label': 'Enddatum' }) : null,
      istAdmin ? h('select', { className: 'ps-stv-sel', value: shopF, onChange: function (e) { setShopF(e.target.value); setMitF('__alle__'); }, 'aria-label': 'Standort' }, h('option', { value: '__alle__' }, 'Alle Standorte'), shops.map(function (s) { return h('option', { key: s.id, value: s.id }, s.name); })) : null,
      !mitarbeiterModus ? h('select', { className: 'ps-stv-sel', value: mitF, onChange: function (e) { setMitF(e.target.value); }, 'aria-label': 'Mitarbeiter' }, h('option', { value: '__alle__' }, 'Alle Mitarbeiter'), mitListe.map(function (m) { return h('option', { key: m, value: m }, m); })) : null,
      h('button', { type: 'button', className: 'ps-stv-btn', onClick: function () { try { root.PSZaehler && root.PSZaehler.flush(); } catch (e) {} setTick(tick + 1); } }, '↻ Aktualisieren'),
      props.onWeitere ? h('button', { type: 'button', className: 'ps-stv-btn', onClick: props.onWeitere }, 'Weitere Auswertungen') : null);

    var inhaltEl = daten.laden ? h('div', { className: 'ps-stv-card ps-stv-meta' }, 'Statistik wird geladen …') :
      h(React.Fragment, null,
        h('div', { className: 'ps-stv-kpis' }, karteMenge(), karteQualitaet(), karteArchiv(), karteStatus()),
        hinweise,
        h('div', { className: 'ps-stv-grid2' }, diagrammMenge(), diagrammQualitaet()),
        h('div', { className: 'ps-stv-grid2' }, diagrammFelder(), tabelleMitarbeiter() || h('div', { className: 'ps-stv-card' }, h('div', { className: 'ps-stv-h' }, 'So wird gezählt'), h('div', { className: 'ps-stv-meta' }, 'Ein Pencil Selling zählt genau einmal: beim ersten Wechsel von Seite 1 auf Seite 2. Zurückblättern, Seite 3, PDF, Archivieren, Pausieren, Fortsetzen oder Neuladen zählen nicht erneut. Qualität bestanden = mindestens 8 der 10 Felder der Bedarfsermittlung ausgefüllt (grüner Punkt). Ziel: 75 %.'))),
        archivListe());
    return root.ReactDOM.createPortal(h('div', { className: 'ps-stv', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Statistik' }, oben,
      h('div', { className: 'ps-stv-body' }, h('div', { className: 'ps-stv-wrap' }, filter, inhaltEl)),
      viewer && api.Viewer ? h(api.Viewer, { buf: viewer.buf, name: viewer.name, onClose: function () { setViewer(null); } }) : null), root.document.body);
  }

  var exp = { VERSION: VERSION, ZV: ZV, PSZeit: PSZeit, PSQualitaet: PSQualitaet, PSAuswertung: PSAuswertung, createZaehler: createZaehler, PSStatistikVoll: PSStatistikVoll };
  root.PSStatistik = exp;
  root.PSZeit = PSZeit; root.PSQualitaet = PSQualitaet; root.PSAuswertung = PSAuswertung; root.PSStatistikVoll = PSStatistikVoll;
  if (typeof module !== 'undefined' && module.exports) module.exports = exp;
})(typeof window !== 'undefined' ? window : globalThis);

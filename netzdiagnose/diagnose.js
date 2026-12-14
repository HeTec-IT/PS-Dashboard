/* HeTec Sales – Netzdiagnose (eigenständig, ohne Anmeldung, ohne Serverkontakt außer der Gegenprobe auf die eigene Seite).
 * Prüft vom Gerät aus, ob https://hetec.wobis.io antwortet. Reine Diagnose: Das Ergebnis gibt nichts frei und sperrt nichts.
 *
 * Technik: HEAD-Anfrage im Modus "no-cors" ohne Cookies und ohne Referrer.
 *  - Antwortet Wobis mit gültigem Zertifikat (egal mit welchem HTTP-Status), wird die Anfrage erfüllt  -> erreichbar.
 *  - DNS-Fehler, keine Route, Zeitüberschreitung, ungültiges Zertifikat, verweigerte Browserberechtigung -> Fehler.
 *  - HEAD statt GET: keine Seitenübertragung (wenig Last bei Wobis) und Service Worker, die nur GET behandeln,
 *    können die Antwort nicht aus einem Zwischenspeicher liefern.
 */
(function () {
  'use strict';

  var VERSION = 'HS-NETZ 2';
  var ZIEL = 'https://hetec.wobis.io/';
  var ZIEL_URSPRUNG = 'https://hetec.wobis.io';
  var ZEITLIMIT_MS = 5000;     // je Versuch
  var WIEDERHOLUNG_MS = 1500;  // Pause vor dem zweiten Versuch (kurze WLAN-Aussetzer)
  var INTERVALL_MS = 30000;    // Dauerprüfung, nur bei sichtbarer Seite
  var VERLAUF_MAX = 20;
  var MERKER = 'hsNetzOhneAbfrage';  // dieser Browser verlangt für die Probe keine Berechtigungsabfrage (durch Erfolg belegt)

  var el = function (id) { return document.getElementById(id); };
  var laeuft = false, geplant = null, entprellt = null, cspGesperrt = false, letztes = null, verlauf = [];

  // ---------- Hilfen ----------
  function warte(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function zwei(n) { return (n < 10 ? '0' : '') + n; }
  function uhr(d) { return zwei(d.getHours()) + ':' + zwei(d.getMinutes()) + ':' + zwei(d.getSeconds()); }
  function datum(d) { return zwei(d.getDate()) + '.' + zwei(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + uhr(d); }
  function setze(id, text) { el(id).textContent = text; }

  function geraet() {
    var ua = navigator.userAgent || '', d = navigator.userAgentData, browser = 'Unbekannt', system = 'Unbekannt', m;
    if (d && d.brands && d.brands.length) {
      var marke = null;
      for (var i = 0; i < d.brands.length; i++) {
        var b = d.brands[i];
        if (/not.?a.?brand/i.test(b.brand)) continue;
        if (!marke || /chromium/i.test(marke.brand)) marke = b;
      }
      if (marke) browser = marke.brand.replace('Microsoft Edge', 'Edge').replace('Google Chrome', 'Chrome') + ' ' + marke.version;
    } else if ((m = ua.match(/Edg(?:A|iOS)?\/(\d+)/))) browser = 'Edge ' + m[1];
    else if ((m = ua.match(/CriOS\/(\d+)/))) browser = 'Chrome ' + m[1];
    else if ((m = ua.match(/FxiOS\/(\d+)/)) || (m = ua.match(/Firefox\/(\d+)/))) browser = 'Firefox ' + m[1];
    else if ((m = ua.match(/SamsungBrowser\/(\d+)/))) browser = 'Samsung Internet ' + m[1];
    else if ((m = ua.match(/Chrome\/(\d+)/))) browser = 'Chrome ' + m[1];
    else if ((m = ua.match(/Version\/(\d+(?:\.\d+)?).*Safari/))) browser = 'Safari ' + m[1];

    if ((m = ua.match(/iPhone OS (\d+)/))) system = 'iOS ' + m[1];
    else if ((m = ua.match(/iPad; CPU OS (\d+)/))) system = 'iPadOS ' + m[1];
    else if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) system = 'iPadOS';
    else if ((m = ua.match(/Android (\d+)/))) system = 'Android ' + m[1];
    else if (/Android/.test(ua) || (d && d.platform === 'Android')) system = 'Android';
    else if (/Windows NT/.test(ua) || (d && d.platform === 'Windows')) system = 'Windows';
    else if (/Mac OS X/.test(ua)) system = 'macOS';
    else if (/CrOS/.test(ua)) system = 'ChromeOS';
    else if (/Linux/.test(ua)) system = navigator.maxTouchPoints > 1 ? 'Android (Desktop-Ansicht)' : 'Linux';
    return { browser: browser, system: system };
  }

  function alsApp() {
    try { return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; }
    catch (e) { return false; }
  }

  function verbindungsart() {
    var c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    var art = (c && c.type) ? ({ wifi: 'WLAN', cellular: 'Mobilfunk', ethernet: 'LAN', none: 'keine' }[c.type] || c.type) : 'Art nicht auslesbar';
    return art + ', ' + (navigator.onLine === false ? 'offline' : 'online');
  }

  // Berechtigung "Lokales Netzwerk" (Chrome/Edge). Safari kennt sie nicht -> 'nicht vorhanden'.
  // Chrome/Edge ab 145: "local-network"; 142-144: "local-network-access". Ein "denied" unter einem der Namen zählt.
  function berechtigung() {
    if (!navigator.permissions || !navigator.permissions.query) return Promise.resolve('nicht vorhanden');
    var frage = function (name) {
      var p;
      try { p = navigator.permissions.query({ name: name }); } catch (e) { return Promise.resolve(null); }
      return p.then(function (s) { return s.state; }, function () { return null; });
    };
    return Promise.all([frage('local-network'), frage('local-network-access')]).then(function (z) {
      if (z[0] === 'denied' || z[1] === 'denied') return 'denied';
      return z[0] || z[1] || 'nicht vorhanden';
    });
  }

  function ohneAbfrage() { try { return window.localStorage.getItem(MERKER) === '1'; } catch (e) { return false; } }
  function merkeOhneAbfrage() { try { window.localStorage.setItem(MERKER, '1'); } catch (e) {} }

  function einzelprobe() {
    var ctl = ('AbortController' in window) ? new AbortController() : null;
    var t0 = performance.now(), abgelaufen = false;
    var zeit = setTimeout(function () { abgelaufen = true; if (ctl) ctl.abort(); }, ZEITLIMIT_MS);
    var opt = { method: 'HEAD', mode: 'no-cors', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'follow' };
    if (ctl) opt.signal = ctl.signal;
    var anfrage = fetch(ZIEL, opt).then(
      function () { return { ok: true, ms: Math.round(performance.now() - t0) }; },
      function () { return { ok: false, ms: Math.round(performance.now() - t0), art: abgelaufen ? 'zeit' : 'netz' }; }
    );
    // Ohne AbortController (sehr alte Browser) begrenzt ein Wettlauf die Wartezeit.
    var grenze = new Promise(function (r) { setTimeout(function () { r({ ok: false, ms: ZEITLIMIT_MS, art: 'zeit' }); }, ZEITLIMIT_MS + 250); });
    return Promise.race([anfrage, grenze]).then(function (r) { clearTimeout(zeit); return r; });
  }

  // Gegenprobe: Ist die eigene Seite (Internet) erreichbar? HEAD, damit kein Service-Worker-Cache antwortet.
  function gegenprobe() {
    var ctl = ('AbortController' in window) ? new AbortController() : null;
    var zeit = setTimeout(function () { if (ctl) ctl.abort(); }, 4000);
    var opt = { method: 'HEAD', cache: 'no-store', credentials: 'omit' };
    if (ctl) opt.signal = ctl.signal;
    return fetch('diagnose.css?g=' + Date.now(), opt).then(
      function (r) { clearTimeout(zeit); return !!r && r.status > 0 && r.status < 500; },
      function () { clearTimeout(zeit); return false; }
    );
  }

  // ---------- Ablauf ----------
  function bewerte(r, vorher, nachher, internet) {
    var e = { zeit: new Date(), probe: 'nicht erreichbar', ms: null, sperre: 'keine', ursache: '–', berechtigung: nachher, internet: internet };
    if (r.ok) {
      e.zustand = 'ok'; e.status = 'Autorisiertes Netzwerk erkannt'; e.probe = 'erreichbar'; e.ms = r.ms;
      if (r.wiederholt) e.ursache = 'erster Versuch fehlgeschlagen, zweiter erfolgreich';
      if (nachher === 'prompt') { merkeOhneAbfrage(); e.sperre = 'keine (dieser Browser verlangt keine Berechtigung)'; }
      return e;
    }
    if (cspGesperrt) {
      e.zustand = 'unklar'; e.status = 'Netzwerkprüfung momentan nicht möglich'; e.probe = 'nicht durchführbar';
      e.sperre = 'Sicherheitsrichtlinie der Seite (CSP) blockiert die Anfrage';
      e.ursache = 'Wobis-Adresse fehlt in der Freigabeliste der Seite';
      return e;
    }
    if (nachher === 'denied') {
      e.zustand = 'unklar'; e.status = 'Netzwerkprüfung momentan nicht möglich'; e.probe = 'nicht durchführbar';
      e.sperre = 'Berechtigung „Lokales Netzwerk“ ist im Browser blockiert';
      e.ursache = 'In den Website-Einstellungen des Browsers wieder zulassen';
      return e;
    }
    if (!internet) {
      e.zustand = 'unklar'; e.status = 'Netzwerkprüfung momentan nicht möglich'; e.probe = 'nicht durchführbar';
      e.ursache = 'Keine Internetverbindung';
      return e;
    }
    e.zustand = 'nein'; e.status = 'Kein autorisiertes Netzwerk erkannt';
    var offen = nachher === 'prompt' && !ohneAbfrage();
    if (offen) e.sperre = 'Berechtigung „Lokales Netzwerk“ nicht erteilt (evtl. nicht nötig)';
    if (r.art === 'zeit') e.ursache = 'Zeitüberschreitung nach ' + (ZEITLIMIT_MS / 1000) + ' s – Adresse von hier nicht erreichbar';
    else if (offen) e.ursache = 'Nicht erreichbar oder Berechtigungsabfrage nicht beantwortet';
    else e.ursache = 'Keine Verbindung (Namensauflösung, Route oder Zertifikat – der Browser nennt den Grund nicht)';
    return e;
  }

  function zeige(e) {
    var g = geraet();
    el('statuskarte').setAttribute('data-zustand', e.zustand);
    setze('statusTitel', e.status);
    setze('statusDetail', e.zustand === 'ok' ? 'hetec.wobis.io antwortet in ' + e.ms + ' ms.' : e.ursache);
    setze('wBrowser', g.browser); setze('wSystem', g.system);
    setze('wProbe', e.probe); setze('wZeit', e.ms === null ? '–' : e.ms + ' ms');
    setze('wStatus', e.status); setze('wSperre', e.sperre); setze('wUrsache', e.ursache);
    setze('wWann', datum(e.zeit));
    setze('wInternet', e.internet ? 'erreichbar' : 'nicht erreichbar');
    setze('wVerbindung', verbindungsart());
    setze('wPwa', alsApp() ? 'ja' : 'nein');
    setze('wSw', (navigator.serviceWorker && navigator.serviceWorker.controller) ? 'ja' : 'nein');
    zeile();
  }

  function zeile() {
    if (!letztes) { el('zeile').value = ''; return; }
    var g = geraet(), e = letztes, ort = el('ort').value || 'nicht angegeben';
    el('zeile').value = [
      VERSION, datum(e.zeit), 'Ort: ' + ort, g.browser + ' / ' + g.system,
      'Wobis: ' + e.probe + (e.ms === null ? '' : ' (' + e.ms + ' ms)'),
      'Status: ' + e.status, 'Berechtigung: ' + e.berechtigung, 'Beschränkung: ' + e.sperre, 'Ursache: ' + e.ursache,
      'Internet: ' + (e.internet ? 'ja' : 'nein'), 'Verbindung: ' + verbindungsart(),
      'App: ' + (alsApp() ? 'ja' : 'nein'),
      'SW: ' + ((navigator.serviceWorker && navigator.serviceWorker.controller) ? 'ja' : 'nein')
    ].join(' | ');
  }

  function verlaufZeigen() {
    var ol = el('verlauf');
    while (ol.firstChild) ol.removeChild(ol.firstChild);
    verlauf.forEach(function (v) {
      var li = document.createElement('li'), a = document.createElement('span'), b = document.createElement('span'), c = document.createElement('span');
      a.className = 'uhr'; a.textContent = uhr(v.zeit);
      b.className = 'z-' + v.zustand; b.textContent = v.status + (v.ms === null ? '' : ' · ' + v.ms + ' ms');
      c.className = 'klein'; c.textContent = v.ausloeser;
      li.appendChild(a); li.appendChild(b); li.appendChild(c); ol.appendChild(li);
    });
  }

  function pruefe(ausloeser, mitGeste) {
    if (laeuft) return Promise.resolve();
    laeuft = true; clearTimeout(geplant);
    el('pruefen').disabled = true;
    return berechtigung().then(function (vorher) {
      // Ohne Tippen keine Anfrage auslösen, die eine Berechtigungsabfrage öffnen würde.
      if (vorher === 'prompt' && !mitGeste && !ohneAbfrage()) {
        el('erlaubnisHinweis').hidden = false;
        el('statuskarte').setAttribute('data-zustand', 'start');
        setze('statusTitel', 'Bereit');
        setze('statusDetail', 'Tippe auf „Verbindung prüfen“. Fragt der Browser nach einer Berechtigung, tippe auf „Zulassen“.');
        return null;
      }
      el('statuskarte').setAttribute('data-zustand', 'laeuft');
      setze('statusTitel', 'Netzwerkprüfung läuft'); setze('statusDetail', 'Bitte kurz warten …');
      cspGesperrt = false;
      return einzelprobe().then(function (r) {
        if (r.ok || vorher === 'denied') return r;
        return warte(cspGesperrt ? 0 : 80).then(function () {
          if (cspGesperrt) return r;
          return warte(WIEDERHOLUNG_MS).then(einzelprobe).then(function (r2) { if (r2.ok) r2.wiederholt = true; return r2; });
        });
      }).then(function (r) {
        return Promise.all([berechtigung(), r.ok ? Promise.resolve(true) : gegenprobe(), warte(80)]).then(function (x) {
          var e = bewerte(r, vorher, x[0], x[1]);
          e.ausloeser = ausloeser;
          letztes = e;
          verlauf.unshift(e); if (verlauf.length > VERLAUF_MAX) verlauf.pop();
          if (x[0] !== 'prompt' || ohneAbfrage()) el('erlaubnisHinweis').hidden = true;
          zeige(e); verlaufZeigen();
          return e;
        });
      });
    }).then(function (e) { fertig(); return e; }, function () { fertig(); });
  }

  function fertig() {
    laeuft = false; el('pruefen').disabled = false;
    clearTimeout(geplant);
    if (el('dauer').checked) geplant = setTimeout(function () {
      if (document.visibilityState === 'visible') pruefe('automatisch', false); else fertig();
    }, INTERVALL_MS);
  }

  function beiEreignis(name) {
    if (!el('dauer').checked) return;
    clearTimeout(entprellt);
    entprellt = setTimeout(function () { if (document.visibilityState === 'visible') pruefe(name, false); }, 500);
  }

  // ---------- Start ----------
  document.addEventListener('securitypolicyviolation', function (ev) {
    if (String(ev.blockedURI || '').indexOf(ZIEL_URSPRUNG) === 0) cspGesperrt = true;
  });
  el('pruefen').addEventListener('click', function () { pruefe('von Hand', true); });
  el('dauer').addEventListener('change', function () { if (el('dauer').checked) fertig(); else clearTimeout(geplant); });
  el('ort').addEventListener('change', zeile);
  el('kopieren').addEventListener('click', function () {
    var t = el('zeile'), knopf = el('kopieren'), alt = 'Ergebnis kopieren';
    if (!t.value) return;
    var ok = function () { knopf.textContent = 'Kopiert'; setTimeout(function () { knopf.textContent = alt; }, 1500); };
    var notfall = function () { t.focus(); t.select(); try { document.execCommand('copy'); ok(); } catch (e) {} };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t.value).then(ok, notfall); else notfall();
  });
  window.addEventListener('online', function () { beiEreignis('wieder online'); });
  window.addEventListener('offline', function () { beiEreignis('offline'); });
  window.addEventListener('pageshow', function (ev) { if (ev.persisted) beiEreignis('App wieder geöffnet'); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') beiEreignis('zurück zur App'); });
  var verb = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (verb && verb.addEventListener) verb.addEventListener('change', function () { beiEreignis('Netzwechsel'); });

  var g0 = geraet();
  setze('wBrowser', g0.browser); setze('wSystem', g0.system); setze('wVerbindung', verbindungsart());
  setze('wPwa', alsApp() ? 'ja' : 'nein');
  pruefe('Start', false);
})();

/*
 * Umzug auf den eigenen Server (ps.hetec-gmbh.de). Wirkt NUR auf der bisherigen Adresse (hetec-it.github.io).
 * Weiterleitung erst, wenn auf diesem Gerät keine Statistik- oder Archivvorgänge mehr ausstehen (nichts geht verloren);
 * spätestens nach 72 Stunden. Auf ps.hetec-gmbh.de ohne jede Wirkung.
 */
(function () {
  'use strict';
  if (location.hostname !== 'hetec-it.github.io') return;
  var ZIEL = 'https://ps.hetec-gmbh.de/o2/' + (/index-neu\.html$/.test(location.pathname) ? 'index-neu.html' : '');
  var K = 'ps_umzug_seit', MAX = 72 * 3600 * 1000;
  function offen() {
    var n = 0;
    try { if (window.PSZaehler && PSZaehler.offenePatches) n += PSZaehler.offenePatches().length; } catch (e) {}
    if (!window.PSArchivQueue) return Promise.resolve(n);
    return PSArchivQueue.queue('o2').all().then(function (l) {
      return n + l.filter(function (r) { return r && r.pdfBlob && r.status !== 'verified' && r.status !== 'discarded'; }).length;
    }).catch(function () { return n; });
  }
  function hinweis(t) {
    var d = document.getElementById('ps-umzug-hinweis');
    if (!d) { d = document.createElement('div'); d.id = 'ps-umzug-hinweis'; d.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:99999;background:#0f172a;color:#fff;padding:10px 16px;border-radius:12px;font:14px system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.25)'; document.body.appendChild(d); }
    d.textContent = t;
  }
  function pruefe() {
    var seit = 0;
    try { seit = +localStorage.getItem(K) || 0; if (!seit) { seit = Date.now(); localStorage.setItem(K, String(seit)); } } catch (e) { seit = Date.now(); }
    offen().then(function (n) {
      if (n === 0 || Date.now() - seit > MAX) { location.replace(ZIEL); return; }
      hinweis('Pencil Selling zieht auf die neue Adresse um – noch ' + n + (n === 1 ? ' Vorgang wird' : ' Vorgänge werden') + ' gesendet …');
      try { if (window.PSZaehler && PSZaehler.flush) PSZaehler.flush(); } catch (e) {}
      setTimeout(pruefe, 30000);
    });
  }
  window.addEventListener('load', function () { setTimeout(pruefe, 5000); });
})();

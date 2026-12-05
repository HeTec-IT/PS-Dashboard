/*!
 * HeTec Smart Advisor – optionale Sprachausgabe
 * ---------------------------------------------
 * Nutzt ausschließlich die im Betriebssystem installierten Stimmen
 * (SpeechSynthesis mit voice.localService === true). Stimmen, die der
 * Browser über einen Server erzeugt, werden bewusst nicht verwendet,
 * damit kein Beratungstext das Gerät verlässt.
 *
 * Die Ausgabe startet nur nach ausdrücklicher Aktivierung durch den Kunden.
 */
(function (global) {
  'use strict';

  /* Heuristik für weibliche Stimmen je Plattform. */
  var FEMALE = /(female|frau|weiblich|anna|helena|katja|marlene|petra|vicki|amelie|audrey|aurelie|c[eé]line|samantha|karen|moira|tessa|fiona|serena|zira|hazel|susan|linda|sonia|google deutsch|paulina|monica|mónica|esperanza|luciana|alice|federica|elsa|yelena|milena|katya|ioana|andika|zosia|ewa|agnieszka|yelda|filiz|seda|laila|maged.*female|hoda|salma|joana|raquel|luciana|carmit|damayanti|mariska|nora|satu|yuna|sora)/i;
  var MALE = /(male|mann|m[aä]nnlich|yannick|markus|stefan|daniel|thomas|alex|fred|rishi|george|james|diego|jorge|luca|cosimo|yuri|pavel|maxim|andrei|krzysztof|adam|jacek|tolga|ahmet|maged|tarik|felipe|ricardo|oliver|david|matej)/i;

  function Voice(opts) {
    opts = opts || {};
    this.enabled = false;
    this.supported = !!(global.speechSynthesis && global.SpeechSynthesisUtterance);
    this.voices = [];
    this.lang = 'de-DE';
    this.onBoundary = opts.onBoundary || function () { };
    this.onStart = opts.onStart || function () { };
    this.onEnd = opts.onEnd || function () { };
    this._utt = null;
    var self = this;
    if (this.supported) {
      this._refresh();
      if (typeof speechSynthesis.addEventListener === 'function') {
        speechSynthesis.addEventListener('voiceschanged', function () { self._refresh(); });
      }
    }
  }

  Voice.prototype._refresh = function () {
    try {
      this.voices = (speechSynthesis.getVoices() || []).filter(function (v) {
        /* Nur lokale Stimmen: keine Übertragung an externe Dienste. */
        return v.localService !== false;
      });
    } catch (e) { this.voices = []; }
  };

  /* Beste lokale Stimme für einen Sprachcode, weibliche bevorzugt. */
  Voice.prototype.pick = function (code) {
    if (!this.voices.length) this._refresh();
    var base = String(code || 'de').split('-')[0].toLowerCase();
    var cand = this.voices.filter(function (v) {
      return String(v.lang || '').toLowerCase().replace('_', '-').indexOf(base) === 0;
    });
    if (!cand.length) return null;
    var exact = cand.filter(function (v) {
      return String(v.lang || '').toLowerCase().replace('_', '-') === String(code).toLowerCase();
    });
    var pool = exact.length ? exact : cand;
    var fem = pool.filter(function (v) { return FEMALE.test(v.name) && !MALE.test(v.name); });
    if (fem.length) return fem[0];
    var neutral = pool.filter(function (v) { return !MALE.test(v.name); });
    return (neutral[0] || pool[0]);
  };

  Voice.prototype.availableFor = function (code) {
    return this.supported && !!this.pick(code);
  };

  Voice.prototype.cancel = function () {
    this._utt = null;
    if (this.supported) { try { speechSynthesis.cancel(); } catch (e) { } }
  };

  Voice.prototype.speak = function (text, code) {
    this.cancel();
    if (!this.enabled || !this.supported || !text) return false;
    var v = this.pick(code);
    if (!v) return false;
    var u = new SpeechSynthesisUtterance(text);
    u.voice = v;
    u.lang = v.lang || code;
    u.rate = 0.97; u.pitch = 1.04; u.volume = 1;
    var self = this;
    u.onstart = function () { self.onStart(); };
    u.onboundary = function (e) { self.onBoundary(e); };
    u.onend = function () { if (self._utt === u) { self._utt = null; self.onEnd(); } };
    u.onerror = function () { if (self._utt === u) { self._utt = null; self.onEnd(); } };
    this._utt = u;
    try { speechSynthesis.speak(u); } catch (e) { return false; }
    return true;
  };

  global.HeTecVoice = Voice;
})(window);

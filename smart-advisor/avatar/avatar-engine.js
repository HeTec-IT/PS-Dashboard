/*!
 * HeTec Smart Advisor – Avatar-Engine (V13)
 * -----------------------------------------
 * Ebenenanimation für die bestehende Beraterinnen-Illustration.
 * Läuft vollständig lokal, ohne Bibliothek, ohne externen Dienst.
 *
 * Grundsatz seit V13: Es wird nichts neu gezeichnet, was die Illustration
 * schon enthält. Mund, Augen und Arm sind Originalpixel; bewegt werden
 * nur sauber getrennte Bildteile:
 *   - Arm:   EIN starres Teil, dreht um den Ellbogen.
 *   - Mund:  Oberlippe/Zähne stehen fest, die Unterlippe wandert
 *            spaltenweise nach oben (Kiefer-Rig). Mundwinkel bleiben fest.
 *   - Augen: Iris verschiebt sich minimal in der Lidspalte, das Lid
 *            wird beim Blinzeln weich eingeblendet.
 * Gesichtsteile haben KEINE Parallaxe gegenüber dem Kopf – sie sitzen
 * immer exakt dort, wo sie im Original sitzen.
 */
(function (global) {
  'use strict';

  var RIG = global.HETEC_AVATAR_RIG;
  if (!RIG) { console.warn('[avatar] rig.js fehlt'); return; }

  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  var rnd = function (a, b) { return a + Math.random() * (b - a); };

  /* Reproduzierbares, weiches Rauschen für unregelmäßige Eigenbewegung. */
  function Noise(seed) {
    var s = seed || 1, p = [];
    for (var i = 0; i < 256; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; p.push(s / 0x7fffffff); }
    this.at = function (t) {
      var i0 = Math.floor(t), f = t - i0;
      var a = p[i0 & 255], b = p[(i0 + 1) & 255];
      var u = f * f * (3 - 2 * f);
      return (a + (b - a) * u) * 2 - 1;
    };
  }

  /* Gefederter Parameter (Eigenfrequenz w, Dämpfung z), stabil integriert. */
  function Spring(value, omega, zeta) {
    this.v = value; this.target = value; this.vel = 0;
    this.w = omega === undefined ? 8 : omega;
    this.z = zeta === undefined ? 1 : zeta;
  }
  Spring.prototype.step = function (dt) {
    var n = Math.min(8, Math.max(1, Math.ceil(dt / 0.008))), h = dt / n, i;
    for (i = 0; i < n; i++) {
      var a = this.w * this.w * (this.target - this.v) - 2 * this.z * this.w * this.vel;
      this.vel += a * h;
      this.v += this.vel * h;
    }
    return this.v;
  };
  Spring.prototype.set = function (v) { this.v = this.target = v; this.vel = 0; };

  /* Viseme: open 0..1 (1 = Lächeln der Originalzeichnung), narrow 0..1 (gespitzt) */
  var VIS = {
    rest: { open: 0.30, narrow: 0.00 },
    M: { open: 0.00, narrow: 0.00 },
    F: { open: 0.16, narrow: 0.00 },
    A: { open: 1.00, narrow: 0.05 },
    E: { open: 0.72, narrow: 0.00 },
    I: { open: 0.50, narrow: 0.00 },
    O: { open: 0.80, narrow: 0.75 },
    U: { open: 0.46, narrow: 1.00 },
    C: { open: 0.48, narrow: 0.10 },
    S: { open: 0.30, narrow: 0.00 },
    L: { open: 0.58, narrow: 0.05 }
  };

  var LATIN = {
    a: 'A', á: 'A', à: 'A', â: 'A', ä: 'A', ã: 'A', å: 'A', ą: 'A',
    e: 'E', é: 'E', è: 'E', ê: 'E', ë: 'E', ę: 'E',
    i: 'I', í: 'I', ì: 'I', î: 'I', ï: 'I', y: 'I', ı: 'I',
    o: 'O', ó: 'O', ò: 'O', ô: 'O', õ: 'O', ö: 'O',
    u: 'U', ú: 'U', ù: 'U', û: 'U', ü: 'U', ů: 'U',
    m: 'M', b: 'M', p: 'M',
    f: 'F', v: 'F', w: 'F',
    s: 'S', z: 'S', ş: 'S', ś: 'S', ž: 'S', ș: 'S', c: 'S', ç: 'S', ć: 'S',
    l: 'L', n: 'L', t: 'L', d: 'L', ł: 'L', ń: 'L', ț: 'L',
    r: 'C', g: 'C', ğ: 'C', h: 'C', j: 'C', k: 'C', q: 'C', x: 'C'
  };
  var CYR = {
    а: 'A', я: 'A', э: 'E', е: 'E', є: 'E', и: 'I', і: 'I', ы: 'I', й: 'I',
    о: 'O', ё: 'O', у: 'U', ю: 'U', ў: 'U',
    м: 'M', б: 'M', п: 'M', в: 'F', ф: 'F',
    с: 'S', з: 'S', ц: 'S', ш: 'S', щ: 'S', ч: 'S', ж: 'S',
    л: 'L', н: 'L', т: 'L', д: 'L', р: 'C', г: 'C', ґ: 'C', к: 'C', х: 'C'
  };
  var ARAB = {
    'ا': 'A', 'أ': 'A', 'آ': 'A', 'ى': 'A', 'ة': 'A', 'و': 'U', 'ؤ': 'U',
    'ي': 'I', 'ئ': 'I', 'م': 'M', 'ب': 'M', 'پ': 'M', 'ف': 'F', 'ڤ': 'F',
    'س': 'S', 'ش': 'S', 'ص': 'S', 'ز': 'S', 'ث': 'S', 'ذ': 'S', 'ظ': 'S',
    'ل': 'L', 'ن': 'L', 'ت': 'L', 'د': 'L', 'ط': 'L', 'ض': 'L',
    'ر': 'C', 'ك': 'C', 'ق': 'C', 'غ': 'C', 'خ': 'C', 'ح': 'C', 'ه': 'C',
    'ع': 'A', 'ج': 'C'
  };

  function visemeFor(ch) {
    if (!ch) return null;
    var c = ch.toLowerCase();
    if (/[\s]/.test(c)) return 'rest';
    if (/[.!?;:,،؛؟…]/.test(c)) return 'rest';
    if (LATIN[c]) return LATIN[c];
    if (CYR[c]) return CYR[c];
    if (ARAB[ch]) return ARAB[ch];
    if (/[؀-ۿ]/.test(ch)) return 'C';
    if (/[a-zà-ž]/.test(c)) return 'C';
    return null;
  }


  /* Ausdruck: Ruheöffnung des Mundes, Brauen, Lidöffnung, Kopfneigung */
  var EXPR = {
    neutral: { open: 0.42, browRaise: 0.00, browTilt: 0.00, eye: 1.00, headPitch: 0.00 },
    warm: { open: 0.62, browRaise: 0.10, browTilt: 0.00, eye: 0.98, headPitch: 0.02 },
    listening: { open: 0.48, browRaise: 0.28, browTilt: 0.12, eye: 1.00, headPitch: -0.05 },
    thinking: { open: 0.10, browRaise: -0.25, browTilt: -0.30, eye: 0.90, headPitch: 0.08 },
    delighted: { open: 1.00, browRaise: 0.45, browTilt: 0.08, eye: 0.92, headPitch: -0.03 },
    goodbye: { open: 0.86, browRaise: 0.30, browTilt: 0.04, eye: 0.96, headPitch: -0.02 }
  };

  function Avatar(canvas, opts) {
    opts = opts || {};
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.base = opts.basePath || 'avatar/';
    this.ver = opts.version ? '?v=' + encodeURIComponent(opts.version) : '';
    this.images = {};
    this.loaded = false;
    this.running = false;
    this.motion = opts.motion !== false;
    this.reduced = false;
    this.dpr = 1;
    this.maxDpr = opts.maxDpr || 1.75;
    this.cache = null; this.cacheScale = 0; this.lidBuf = {}; this.mouthBuf = null;
    this.renderMs = 4; this.minFrame = 0; this.acc = 0;
    this.t = 0;
    this.noise = new Noise(7);

    var S = RIG.source;
    this.margin = { l: 16, t: 32, r: 48, b: 4 };
    this.stage = { w: S.w + this.margin.l + this.margin.r, h: S.h + this.margin.t + this.margin.b };

    this.p = {
      headYaw: new Spring(0, 6.0, 0.95), headPitch: new Spring(0, 6.0, 0.95),
      headRoll: new Spring(0, 5.0, 1.00), headY: new Spring(0, 6.5, 0.95),
      bodyLean: new Spring(0, 3.5, 1.00),
      eyeOpenL: new Spring(1, 26, 1.00), eyeOpenR: new Spring(1, 26, 1.00),
      gazeX: new Spring(0.1, 20, 0.90), gazeY: new Spring(0, 20, 0.90),
      browRaise: new Spring(0.10, 10, 1.00), browTilt: new Spring(0, 10, 1.00),
      mOpen: new Spring(0.62, 22, 0.95), mNarrow: new Spring(0, 18, 1.00),
      armAngle: new Spring(0, 14, 0.90)
    };

    this.breath = 0;
    this.expr = 'warm';
    this.speaking = false;
    this.blink = { next: rnd(1.4, 3.2), phase: -1, dur: 0.18, pair: false };
    this.sacc = { next: rnd(0.8, 2.0) };
    this.gaze = { x: 0.1, y: 0 };
    this.gesture = null;
    this.visemeHold = 0;
    this.visemeCool = 0;
    this.jaw = 0;

    this.ready = this._load();
    this._bind();
  }

  Avatar.prototype._load = function () {
    var self = this, names = Object.keys(RIG.layers);
    return Promise.all(names.map(function (n) {
      return new Promise(function (res) {
        var im = new Image();
        im.decoding = 'async';
        im.onload = function () { self.images[n] = im; res(); };
        im.onerror = function () { res(); };
        im.src = self.base + RIG.layers[n].file + self.ver;
      });
    })).then(function () {
      self.loaded = true;
      self.cacheScale = 0;
      self._resize();
      self.render(0);
      return self;
    });
  };

  Avatar.prototype._bind = function () {
    var self = this;
    this._mq = global.matchMedia ? global.matchMedia('(prefers-reduced-motion: reduce)') : null;
    var apply = function () { self.reduced = !!(self._mq && self._mq.matches); };
    apply();
    if (this._mq && this._mq.addEventListener) this._mq.addEventListener('change', function () { apply(); self.render(0); });
    if (global.ResizeObserver) {
      this._ro = new ResizeObserver(function () { self._resize(); self.render(0); });
      this._ro.observe(this.canvas);
    } else {
      global.addEventListener('resize', function () { self._resize(); self.render(0); });
    }
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) self.stop(); else self.start();
    });
  };

  Avatar.prototype._resize = function () {
    var r = this.canvas.getBoundingClientRect();
    var w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    var dpr = Math.min(global.devicePixelRatio || 1, this.maxDpr);
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    this.dpr = dpr; this.cssW = w; this.cssH = h;
    this._rescale();
  };

  /* Ebenen einmalig in Zielauflösung vorskalieren; danach wird 1:1 gezeichnet. */
  Avatar.prototype._rescale = function () {
    if (!this.loaded || !this.cssW) return;
    var sc = Math.min(this.cssW / this.stage.w, this.cssH / this.stage.h) * this.dpr;
    if (!(sc > 0)) return;
    if (this.cacheScale && Math.abs(sc - this.cacheScale) / this.cacheScale < 0.04) return;
    this.cacheScale = sc;
    this.cache = {}; this.lidBuf = {}; this.mouthBuf = null;
    for (var n in RIG.layers) {
      var L = RIG.layers[n], im = this.images[n];
      if (!im) continue;
      var cw = Math.max(1, Math.round(L.w * sc)), ch = Math.max(1, Math.round(L.h * sc));
      var cv = document.createElement('canvas');
      cv.width = cw; cv.height = ch;
      var g = cv.getContext('2d');
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(im, 0, 0, cw, ch);
      this.cache[n] = cv;
    }
  };

  /* --------------------------------------------------------- Steuerbefehle */
  Avatar.prototype.setMotion = function (on) {
    this.motion = !!on;
    if (!this.motion) { this.restPose(); this.render(0); this.stop(); }
    else this.start();
  };

  Avatar.prototype.restPose = function () {
    var e = EXPR[this.expr] || EXPR.warm, p = this.p;
    p.headYaw.set(0); p.headPitch.set(0); p.headRoll.set(0); p.headY.set(0);
    p.bodyLean.set(0); p.eyeOpenL.set(1); p.eyeOpenR.set(1);
    p.gazeX.set(0); p.gazeY.set(0);
    p.browRaise.set(e.browRaise); p.browTilt.set(e.browTilt);
    p.mOpen.set(e.open); p.mNarrow.set(0);
    p.armAngle.set(0);
    this.breath = 0; this.gesture = null;
  };

  Avatar.prototype.setExpression = function (name) {
    if (!EXPR[name]) return;
    this.expr = name;
    var e = EXPR[name], p = this.p;
    p.browRaise.target = e.browRaise; p.browTilt.target = e.browTilt;
    p.headPitch.target = e.headPitch;
  };

  Avatar.prototype.lookAt = function (where) {
    if (where === 'user') this.gaze = { x: 0.0, y: 0.0 };
    else if (where === 'panel') this.gaze = { x: 0.7, y: 0.1 };
    else if (where === 'up') this.gaze = { x: -0.3, y: -0.7 };
    else this.gaze = { x: 0.1, y: 0 };
    this.sacc.next = 0.05;
  };

  Avatar.prototype.playGesture = function (name) {
    if (!this.motion || this.reduced) return;
    var dur = { wave: 2.6, present: 1.8, point: 2.0, think: 2.2, cheer: 1.8, bye: 2.8 }[name];
    if (!dur) return;
    this.gesture = { name: name, t: 0, dur: dur };
    this.start();
  };

  Avatar.prototype.setScene = function (scene) {
    switch (scene) {
      case 'welcome': this.setExpression('warm'); this.lookAt('user'); this.playGesture('wave'); break;
      case 'question': this.setExpression('listening'); this.lookAt('panel'); break;
      case 'answered': this.setExpression('delighted'); this.lookAt('user'); break;
      case 'thinking': this.setExpression('thinking'); this.lookAt('up'); this.playGesture('think'); break;
      case 'result': this.setExpression('delighted'); this.lookAt('panel'); this.playGesture('cheer'); break;
      case 'options': this.setExpression('warm'); this.lookAt('panel'); this.playGesture('point'); break;
      case 'summary': this.setExpression('warm'); this.lookAt('panel'); break;
      case 'goodbye': this.setExpression('goodbye'); this.lookAt('user'); this.playGesture('bye'); break;
      default: this.setExpression('warm'); this.lookAt('default');
    }
  };

  Avatar.prototype.setSpeaking = function (on) {
    this.speaking = !!on;
    if (on) this.start();
  };

  Avatar.prototype.applyViseme = function (key, strength) {
    var v = VIS[key] || VIS.rest, s = strength === undefined ? 1 : strength;
    var rest = (EXPR[this.expr] || EXPR.warm).open;
    /* Zielform anteilig anfahren – Rest bleibt beim Ruheausdruck (Koartikulation) */
    this.p.mOpen.target = v.open * s + Math.min(rest, 0.5) * (1 - s);
    this.p.mNarrow.target = v.narrow * s;
  };

  /* Ein getipptes Zeichen -> Mundform. Wird vom Sprechtext aufgerufen. */
  Avatar.prototype.speakGlyph = function (ch) {
    if (!this.motion || this.reduced) return;
    var key = visemeFor(ch);
    if (!key) return;
    var vowel = 'AEIOU'.indexOf(key) >= 0 || key === 'rest';
    if (!vowel && this.visemeCool > 0) return;        /* Silben- statt Zeichentempo */
    this.visemeCool = vowel ? 0.06 : 0.08;
    var s = key === 'rest' ? 1 : (vowel ? 0.86 : 0.72) + Math.random() * 0.14;
    this.applyViseme(key, s);
    this.visemeHold = key === 'rest' ? 0.18 : 0.12;
    this.start();
  };

  Avatar.prototype.driveJaw = function (level) { this.jaw = clamp(level, 0, 1); };

  Avatar.prototype.start = function () {
    if (this.running || !this.motion || this.reduced) return;
    this.running = true;
    var self = this, last = performance.now();
    var loop = function (now) {
      if (!self.running) return;
      var dt = Math.min(0.05, (now - last) / 1000); last = now;
      self.t += dt;
      self.update(dt);
      self.acc += dt;
      if (self.acc >= self.minFrame) {
        self.acc = 0;
        var t0 = performance.now();
        self.render(dt);
        self.renderMs = self.renderMs * 0.9 + (performance.now() - t0) * 0.1;
        self.minFrame = self.renderMs > 22 ? 0.049 : self.renderMs > 11 ? 0.032 : 0;
      }
      self._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  };

  Avatar.prototype.stop = function () {
    this.running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
  };

  Avatar.prototype.destroy = function () { this.stop(); if (this._ro) this._ro.disconnect(); };

  /* ---------------------------------------------------------------- Update */
  Avatar.prototype.update = function (dt) {
    var p = this.p, t = this.t, e = EXPR[this.expr] || EXPR.warm;

    this.breath = Math.sin(t * 1.05) * 0.5 + 0.5 + this.noise.at(t * 0.33) * 0.10;

    /* ruhige, langsame Eigenbewegung des Kopfes */
    var amp = this.speaking ? 1.15 : 0.85;
    p.headYaw.target = this.noise.at(t * 0.17) * 0.26 * amp;
    p.headPitch.target = e.headPitch + this.noise.at(t * 0.14 + 11) * 0.16 * amp;
    p.headRoll.target = this.noise.at(t * 0.11 + 23) * 0.22;
    p.headY.target = this.noise.at(t * 0.2 + 61) * 0.4;
    p.bodyLean.target = this.noise.at(t * 0.06 + 90) * 0.4;

    /* Blinzeln */
    var bl = this.blink;
    bl.next -= dt;
    if (bl.phase < 0 && bl.next <= 0) {
      bl.phase = 0; bl.pair = Math.random() < 0.15;
      bl.next = rnd(2.8, 6.8);
    }
    if (bl.phase >= 0) {
      bl.phase += dt;
      var d = bl.dur, v;
      if (bl.phase < d * 0.40) v = 1 - bl.phase / (d * 0.40);
      else if (bl.phase < d * 0.55) v = 0;
      else if (bl.phase < d) v = (bl.phase - d * 0.55) / (d * 0.45);
      else { v = 1; bl.phase = bl.pair ? (bl.pair = false, 0) : -1; }
      v = clamp(v, 0, 1); v = v * v * (3 - 2 * v);
      p.eyeOpenL.set(v); p.eyeOpenR.set(v);
    } else {
      p.eyeOpenL.target = e.eye; p.eyeOpenR.target = e.eye;
    }

    /* kleine Blicksprünge um das Blickziel */
    this.sacc.next -= dt;
    if (this.sacc.next <= 0) {
      this.sacc.next = rnd(1.2, 3.6);
      p.gazeX.target = clamp(this.gaze.x + rnd(-0.18, 0.18), -1, 1);
      p.gazeY.target = clamp(this.gaze.y + rnd(-0.14, 0.14), -1, 1);
    }

    /* Gesten: der Arm dreht als Ganzes um den Ellbogen (negativ = Hand hebt sich) */
    if (this.gesture) {
      var G = this.gesture; G.t += dt;
      var u = clamp(G.t / G.dur, 0, 1);
      var w = Math.sin(Math.PI * u); w = w * w * (3 - 2 * w);       /* weich ein/aus */
      var a = 0;
      if (G.name === 'wave' || G.name === 'bye') a = -6 * w + Math.sin(G.t * 9.5) * 4.5 * w;
      else if (G.name === 'present') a = -3.5 * w;
      else if (G.name === 'point') a = -6 * w;
      else if (G.name === 'think') a = 2.5 * w;
      else if (G.name === 'cheer') a = -8 * w + Math.sin(G.t * 7) * 1.5 * w;
      p.armAngle.target = a;
      if (u >= 1) { this.gesture = null; p.armAngle.target = 0; }
    } else {
      p.armAngle.target = this.noise.at(t * 0.1 + 5) * 0.8;       /* fast ruhig */
    }

    /* Mund */
    if (this.visemeCool > 0) this.visemeCool -= dt;
    if (this.visemeHold > 0) this.visemeHold -= dt;
    if (this.jaw > 0) {
      p.mOpen.target = Math.max(p.mOpen.target, this.jaw * 0.8);
      this.jaw = Math.max(0, this.jaw - dt * 2.2);
    }
    if (!this.speaking && this.visemeHold <= 0) {
      p.mOpen.target = e.open;           /* Ruheausdruck */
      p.mNarrow.target = 0;
    }

    for (var k in p) if (p[k] instanceof Spring) p[k].step(dt);
  };

  /* ---------------------------------------------------------------- Render */
  Avatar.prototype.render = function () {
    if (!this.loaded) return;
    var ctx = this.ctx, p = this.p, PV = RIG.pivots;
    if (!this.cssW) this._resize();

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    var sc = Math.min(this.cssW / this.stage.w, this.cssH / this.stage.h);
    var ox = (this.cssW - this.stage.w * sc) / 2;
    var oy = this.cssH - this.stage.h * sc;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.translate(ox, oy);
    ctx.scale(sc, sc);
    ctx.translate(this.margin.l, this.margin.t);
    ctx.imageSmoothingQuality = 'medium';

    var moving = this.motion && !this.reduced;
    var breath = moving ? this.breath : 0;
    var lean = moving ? p.bodyLean.v : 0;

    /* Körper */
    ctx.save();
    ctx.translate(RIG.source.w / 2 + lean * 1.8, RIG.source.h);
    ctx.rotate(lean * 0.0028);
    ctx.scale(1 + breath * 0.002, 1 + breath * 0.0038);
    ctx.translate(-RIG.source.w / 2, -RIG.source.h - breath * 0.6);

    this._img(ctx, 'torso');

    /* Arm: ein starres Teil, dreht um den Ellbogen */
    ctx.save();
    ctx.translate(PV.elbow[0], PV.elbow[1]);
    ctx.rotate((moving ? p.armAngle.v : 0) * Math.PI / 180);
    ctx.translate(-PV.elbow[0], -PV.elbow[1]);
    this._img(ctx, 'arm');
    ctx.restore();

    /* Kopf */
    var yaw = moving ? p.headYaw.v : 0, pitch = moving ? p.headPitch.v : 0;
    var roll = moving ? p.headRoll.v : 0;
    ctx.save();
    ctx.translate(PV.neck[0], PV.neck[1]);
    ctx.rotate(roll * 0.05);
    ctx.translate(yaw * 3.0, pitch * 2.6 + (moving ? p.headY.v : 0) - breath * 1.0);
    ctx.translate(-PV.neck[0], -PV.neck[1]);

    this._img(ctx, 'head_base');
    this._eye(ctx, 'l');
    this._eye(ctx, 'r');
    this._brow(ctx, 'l');
    this._brow(ctx, 'r');
    this._mouth(ctx);

    ctx.restore();
    ctx.restore();
  };

  Avatar.prototype._img = function (ctx, name, dx, dy) {
    var L = RIG.layers[name];
    var im = (this.cache && this.cache[name]) || this.images[name];
    if (!L || !im) return;
    ctx.drawImage(im, L.x + (dx || 0), L.y + (dy || 0), L.w, L.h);
  };

  /* Lidspalte als weiche geschlossene Kurve (Clip für Iris und Lid). */
  Avatar.prototype._aperture = function (ctx, F, grow) {
    var p = F.aperture, n = p.length, i, g = grow || 0;
    var cx = 0, cy = 0;
    for (i = 0; i < n; i++) { cx += p[i][0]; cy += p[i][1]; }
    cx /= n; cy /= n;
    var q = [];
    for (i = 0; i < n; i++) {
      q.push([cx + (p[i][0] - cx) * (1 + g), cy + (p[i][1] - cy) * (1 + g)]);
    }
    ctx.beginPath();
    ctx.moveTo((q[n - 1][0] + q[0][0]) / 2, (q[n - 1][1] + q[0][1]) / 2);
    for (i = 0; i < n; i++) {
      var a = q[i], b = q[(i + 1) % n];
      ctx.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    }
    ctx.closePath();
  };


  /* Lidschluss aus Originalpixeln: Die freigestellte Oberlidkante (Wimper)
   * wandert spaltenweise nach unten bis zur Unterlidkante; darüber wird
   * Lidhaut in den am Original gemessenen Hauttönen gefüllt. Die Augenwinkel
   * haben Lidspaltenhöhe 0 und bleiben fest – wie die Mundwinkel. */
  Avatar.prototype._lid = function (ctx, side, F, open) {
    var D = F.lid, L = RIG.layers['lash_' + side];
    var img = (this.cache && this.cache['lash_' + side]) || null;
    if (!D || !L || !img) return;
    var sc = this.cacheScale || 1, c = 1 - open, n = D.gap.length;
    var STEP = 0.5, x, f, i, gp, tp, d;
    var at = function (arr, fx) {
      if (fx <= 0) return arr[0];
      if (fx >= n - 1) return arr[n - 1];
      var k = Math.floor(fx);
      return arr[k] + (arr[k + 1] - arr[k]) * (fx - k);
    };
    /* Lidhaut: Bildteil mit den fortgesetzten Hauttönen der Umgebung */
    var skinImg = (this.cache && this.cache['lidskin_' + side]) || null, SK = RIG.layers['lidskin_' + side];
    if (c > 0.01) {
      var lo = [];
      ctx.beginPath();
      for (i = 0; i < n; i++) {
        tp = D.top[i]; d = c * D.gap[i];
        if (i === 0) ctx.moveTo(D.x0 + i, tp - 1.4); else ctx.lineTo(D.x0 + i + 0.5, tp - 1.4);
        lo.push([D.x0 + i + 0.5, tp + d + 1.0]);
      }
      for (i = n - 1; i >= 0; i--) ctx.lineTo(lo[i][0], lo[i][1]);
      ctx.closePath();
      if (skinImg && SK) {
        ctx.save(); ctx.clip();
        ctx.drawImage(skinImg, SK.x, SK.y, SK.w, SK.h);
        ctx.restore();
      }
    }
    /* Oberlidkante an neuer Position */
    for (x = L.x; x < L.x + L.w; x += STEP) {
      f = x + STEP / 2 - D.x0;
      gp = (f < -1 || f > n) ? 0 : at(D.gap, f);
      d = c * gp;
      ctx.drawImage(img, (x - L.x) * sc, 0, STEP * sc + 0.6, L.h * sc,
                    x, L.y + d, STEP + 0.6 / sc, L.h);
    }
  };

  Avatar.prototype._eye = function (ctx, side) {
    var F = RIG.face[side === 'l' ? 'eyeL' : 'eyeR'];
    var open = clamp((side === 'l' ? this.p.eyeOpenL.v : this.p.eyeOpenR.v), 0, 1);
    var gx = this.p.gazeX.v * 1.5, gy = this.p.gazeY.v * 1.0;
    /* Iris folgt dem Blick minimal und bleibt in der Lidspalte */
    ctx.save();
    this._aperture(ctx, F, 0.0);
    ctx.clip();
    this._img(ctx, 'iris_' + side, gx, gy - (1 - open) * 1.2);
    ctx.restore();
    this._lid(ctx, side, F, open);
  };

  Avatar.prototype._brow = function (ctx, side) {
    var raise = this.p.browRaise.v, tilt = this.p.browTilt.v * (side === 'l' ? 1 : -1);
    var L = RIG.layers['brow_' + side];
    if (!L) return;
    var px = L.x + L.w / 2, py = L.y + L.h * 0.62;
    ctx.save();
    ctx.translate(0, -raise * 2.4);
    ctx.translate(px, py);
    ctx.rotate(tilt * 0.07);
    ctx.translate(-px, -py);
    this._img(ctx, 'brow_' + side);
    ctx.restore();
  };

  /* --------------------------------------------------------------- Mund
   * Kiefer-Rig aus Originalpixeln: mouth_upper steht fest, mouth_lower
   * wird in schmalen Spalten nach oben geschoben. Die Verschiebung jeder
   * Spalte ist (1 - open) × Öffnungshöhe an dieser Stelle; an den
   * Mundwinkeln ist die Öffnungshöhe 0 – sie bleiben unverrückt.
   * Bei open = 1 entsteht pixelgenau die Originalzeichnung.
   */
  Avatar.prototype._mouth = function (ctx) {
    var R = RIG.face.mouth.rig, U = RIG.layers.mouth_upper, Lw = RIG.layers.mouth_lower;
    var up = this.cache && this.cache.mouth_upper, lo = this.cache && this.cache.mouth_lower;
    if (!R || !U || !Lw || !up || !lo) return;
    var open = clamp(this.p.mOpen.v, 0, 1.0), narrow = clamp(this.p.mNarrow.v, 0, 1);
    var sc = this.cacheScale || 1;
    var B = { x: Math.min(U.x, Lw.x) - 2, y: U.y - 2,
              w: Math.max(U.x + U.w, Lw.x + Lw.w) - Math.min(U.x, Lw.x) + 4,
              h: Math.max(U.y + U.h, Lw.y + Lw.h) - U.y + 4 };
    var bw = Math.max(4, Math.ceil(B.w * sc)), bh = Math.max(4, Math.ceil(B.h * sc));
    var buf = this.mouthBuf;
    if (!buf || buf.cv.width !== bw || buf.cv.height !== bh) {
      var cv = document.createElement('canvas');
      cv.width = bw; cv.height = bh;
      buf = this.mouthBuf = { cv: cv, g: cv.getContext('2d'), sig: -1 };
    }
    var sig = Math.round(open * 400);
    if (sig !== buf.sig) {
      buf.sig = sig;
      var g = buf.g, close = 1 - open;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, bw, bh);
      g.setTransform(sc, 0, 0, sc, -B.x * sc, -B.y * sc);
      g.drawImage(up, U.x, U.y, U.w, U.h);
      /* Unterlippe in halben Quellpixel-Spalten verschieben */
      var STEP = 0.5, n = R.gap.length, x, i, f, gp, d;
      for (x = Lw.x; x < Lw.x + Lw.w; x += STEP) {
        f = x + STEP / 2 - R.x0;
        if (f <= 0 || f >= n - 1) gp = (f <= 0 ? R.gap[0] : R.gap[n - 1]) * (f < -2 || f > n + 1 ? 0 : 1);
        else { i = Math.floor(f); gp = R.gap[i] + (R.gap[i + 1] - R.gap[i]) * (f - i); }
        d = close * (gp + (gp > 0.5 ? 1.7 * close : 0));
        g.drawImage(lo, (x - Lw.x) * sc, 0, STEP * sc + 0.6, Lw.h * sc,
                    x, Lw.y - d, STEP + 0.6 / sc, Lw.h);
      }
    }
    if (narrow > 0.01) {
      var cx = (R.x0 + R.x1) / 2, k = 1 - 0.15 * narrow;
      ctx.save();
      ctx.translate(cx, 0); ctx.scale(k, 1); ctx.translate(-cx, 0);
      ctx.drawImage(buf.cv, B.x, B.y, B.w, B.h);
      ctx.restore();
    } else {
      ctx.drawImage(buf.cv, B.x, B.y, B.w, B.h);
    }
  };

  global.HeTecAvatar = {
    create: function (canvas, opts) { return new Avatar(canvas, opts); },
    visemeFor: visemeFor
  };
})(window);

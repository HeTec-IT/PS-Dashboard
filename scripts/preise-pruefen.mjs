// Prüft eine frisch geholte Preisdatei auf Vollständigkeit und Plausibilität gegenüber der zuletzt gültigen Fassung.
// Gültig: letzte Fassung wird nach preise-sicherung/ gesichert. Ungültig: zuletzt gültige Datei bleibt, Fehler im Protokoll, Schritt schlägt fehl.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const datei = process.argv[2];
const log = (m) => { console.log(m); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, m + '\n'); };
let alt = null;
try { alt = JSON.parse(execFileSync('git', ['show', 'HEAD:' + datei], { encoding: 'utf8' })); } catch { alt = null; }

function blaetter(o, p = '', out = {}) {
  if (Array.isArray(o)) o.forEach((x, i) => blaetter(x, p + '[' + (x && typeof x === 'object' && (x.id ?? x.gen ?? i)) + ']', out));
  else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) blaetter(v, p ? p + '.' + k : k, out);
  else out[p] = o;
  return out;
}
const fehler = [];
let neu;
try { neu = JSON.parse(fs.readFileSync(datei, 'utf8')); } catch (e) { fehler.push('kein gültiges JSON: ' + e.message); }
if (neu) {
  const n = blaetter(neu), zahlen = Object.entries(n).filter(([, v]) => typeof v === 'number');
  if (!zahlen.length) fehler.push('keine Preise enthalten');
  for (const [k, v] of zahlen) if (!Number.isFinite(v) || v < 0 || v > 5000) fehler.push(`unplausibler Wert ${k} = ${v}`);
  if (alt) {
    const a = blaetter(alt), azahlen = Object.entries(a).filter(([, v]) => typeof v === 'number');
    const fehlt = azahlen.filter(([k]) => typeof n[k] !== 'number').map(([k]) => k);
    if (fehlt.length > Math.max(2, azahlen.length * 0.3)) fehler.push(`${fehlt.length} von ${azahlen.length} Preisen fehlen (z. B. ${fehlt.slice(0, 3).join(', ')})`);
    for (const [k, v] of azahlen) {
      const w = n[k];
      if (typeof w === 'number' && v > 0 && w > 0 && (w / v > 3 || w / v < 1 / 3)) fehler.push(`Sprung ${k}: ${v} → ${w}`);
    }
  }
}
if (fehler.length) {
  log(`### Preisprüfung ${datei}: FEHLER – zuletzt gültige Preise bleiben erhalten`);
  fehler.slice(0, 20).forEach((f) => log('- ' + f));
  try { execFileSync('git', ['checkout', 'HEAD', '--', datei]); } catch {}
  process.exit(1);
}
if (alt && JSON.stringify(alt) !== JSON.stringify(neu)) {
  fs.mkdirSync('preise-sicherung', { recursive: true });
  fs.writeFileSync('preise-sicherung/' + datei.split('/').pop(), JSON.stringify(alt, null, 2) + '\n');
}
log(`Preisprüfung ${datei}: ok`);

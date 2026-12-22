#!/usr/bin/env python3
# Ersetzt in _hetec-sales/config/*.php nur die Adressen der drei weiter genutzten bisherigen Flows. Keine Adresse, kein Schlüssel in Ausgabe/Status.
import ftplib, hashlib, io, json, os, re, ssl, subprocess, sys, tempfile, time, urllib.error, urllib.request
from datetime import datetime, timezone
U = os.environ.get
HOST, PORT = U('FA_HOST', 'sxb1plzcpnl508182.prod.sxb1.secureserver.net'), int(U('FA_PORT', '21'))
SITE, ORDNER = U('FA_SITE', 'https://ps.hetec-gmbh.de'), U('FA_ORDNER', '_hetec-sales/config')
WARTEN = int(U('FA_WARTEN', '70')); HIER = os.path.dirname(os.path.abspath(__file__))
FLOWS = [  # Secret, bisherige Flow-Kennung, Bezeichnung
    ('FLOW_ARCHIV_UPLOAD', '6e4980d3-dcb7-4b89-bec5-b9d88d14e5eb', 'Ablage o2'),
    ('FLOW_FH_ARCHIV_UPLOAD', '68f976da-7909-4ad5-b087-fc8072ede002', 'Ablage Fachhandel'),
    ('FLOW_FOLGETERMIN_12', '9838c910-0c08-4c98-95c8-3aea0c34a910', 'Folgetermin'),
]
ALT = {'6e4980d3-dcb7-4b89-bec5-b9d88d14e5eb', '68f976da-7909-4ad5-b087-fc8072ede002', '9838c910-0c08-4c98-95c8-3aea0c34a910',
       '78ada592-82fd-433e-8874-2db3017301f2', 'b2b28ed9-cc33-4864-ab32-9d8369175831', 'c19dac48-35d4-4e8a-80ed-2d45ddc48801'}
schritte = []
def merke(s, t): schritte.append({'schritt': s, 'ergebnis': re.sub(r'https?://\S+', '<adresse>', str(t))[:300]})
def ende(ok):
    json.dump({'lauf': U('GITHUB_RUN_ID', 'lokal'), 'zeit': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), 'auftrag': auftrag,
               'gesamt': 'ok' if ok else 'fehler', 'schritte': schritte}, open(os.path.join(HIER, 'status.json'), 'w'), ensure_ascii=False, indent=1)
    sys.exit(0 if ok else 1)
def rx(kennung): return re.compile(r'https://[^\s\'"<>\\]*/workflows/' + kennung.replace('-', '-?') + r'/[^\s\'"<>\\]*', re.I)
def kennung(url):
    m = re.search(r'/workflows/([0-9a-f-]{32,36})/', url, re.I); return m[1].lower() if m else ''
def gueltig(url):
    if re.search(r'[\s\'"\\<>$]', url): return 'enthält unzulässige Zeichen'
    m = re.match(r'https://([a-z0-9.-]+)(?::443)?/', url, re.I)
    if not m or not re.search(r'\.(environment\.api\.powerplatform\.com|logic\.azure\.com)$', m[1], re.I): return 'ist keine Power-Automate-Adresse'
    if not re.search(r'[?&]sig=[A-Za-z0-9%_~.\-]{20,}', url): return 'ist unvollständig (Signatur fehlt)'
    k = kennung(url)
    if not k: return 'enthält keine Flow-Kennung'
    if k.replace('-', '') in {a.replace('-', '') for a in ALT}: return 'ist noch die bisherige Adresse'
    return ''
def verbinde():
    f = ftplib.FTP_TLS(context=ssl.create_default_context(cafile=U('FA_CAFILE') or None), timeout=90)
    f.connect(HOST, PORT); f.auth(); f.login(U('FTP_USERNAME', ''), U('FTP_PASSWORD', '')); f.prot_p(); f.set_pasv(True); return f
def hole(f, p): b = bytearray(); f.retrbinary('RETR ' + p, b.extend); return bytes(b)
def rechte(f, name):
    z = []; f.retrlines('LIST ' + ORDNER, z.append)
    for l in z:
        t = l.split(None, 8)
        if len(t) == 9 and t[8] == name and len(t[0]) >= 10:
            return ''.join(str(sum(w for c, w in zip(t[0][i:i+3], (4, 2, 1)) if c not in '-')) for i in (1, 4, 7))
    return ''
def lade(f, name, inhalt, modus):  # erst Zwischenname mit gleichen Rechten, dann umbenennen
    ziel, tmp = f'{ORDNER}/{name}', f'{ORDNER}/.{name}.neu.php'
    f.storbinary('STOR ' + tmp, io.BytesIO(inhalt))
    if modus:
        try: f.sendcmd(f'SITE CHMOD {modus} {tmp}')
        except ftplib.Error: pass
    try: f.rename(tmp, ziel)
    except ftplib.Error:
        f.storbinary('STOR ' + ziel, io.BytesIO(inhalt))
        try: f.delete(tmp)
        except ftplib.Error: pass
    if hole(f, ziel) != inhalt: raise RuntimeError('Datei auf dem Server stimmt nicht')
def web(pfad):
    try:
        with urllib.request.urlopen(urllib.request.Request(SITE + pfad, headers={'User-Agent': 'HeTec-Betrieb'}), timeout=40) as r: return r.status, r.read(2000).decode('utf-8', 'replace')
    except urllib.error.HTTPError as e: return e.code, ''
    except Exception: return 0, ''
def gesund():
    for _ in range(3):
        s, t = web(f'/api/health?p={time.time()}'); n, _t = web(f'/api/platform/o2/netz?p={time.time()}')
        if s == 200 and re.sub(r'\s', '', t) == '{"ok":true}' and n == 401: return True
        time.sleep(min(8, WARTEN))
    return False

auftrag = open(os.path.join(HIER, 'auftrag.txt'), encoding='utf-8').readline().strip()
if auftrag not in ('pruefen', 'umstellen'): merke('auftrag', 'unbekannt'); ende(False)
try:
    if not gesund(): merke('vorher', 'Anwendung antwortet nicht wie erwartet – nichts verändert'); ende(False)
    merke('vorher', 'Anwendung gesund')
    neu = {}; fehler = False
    for sec, alt, name in FLOWS:
        u = U(sec, '').strip()
        if not u: merke('secret', f'{name}: {sec} ist leer'); fehler = True; continue
        g = gueltig(u)
        if g: merke('secret', f'{name}: {sec} {g}'); fehler = True; continue
        neu[alt] = u; merke('secret', f'{name}: {sec} gültig (Prüfwert {hashlib.sha256(u.encode()).hexdigest()[:8]})')
    if len({kennung(u) for u in neu.values()}) != len(neu): merke('secret', 'dieselbe Adresse mehrfach hinterlegt'); fehler = True
    f = verbinde()
    namen = sorted(n.rsplit('/', 1)[-1] for n in f.nlst(ORDNER)); namen = [n for n in namen if n.endswith('.php') and not n.startswith('.')]
    dateien = {}; gefunden = dict.fromkeys((a for _, a, _ in FLOWS), 0)
    for n in namen:
        t = hole(f, f'{ORDNER}/{n}').decode('utf-8', 'surrogateescape'); z = {a: len(rx(a).findall(t)) for a in ALT}
        for a in gefunden: gefunden[a] += z[a]
        if any(z.values()): dateien[n] = t; merke('konfiguration', f'{n}: ' + ', '.join(f'{a[:8]}×{c}' for a, c in sorted(z.items()) if c))
    for sec, a, name in FLOWS:
        if not gefunden[a]: merke('konfiguration', f'{name}: bisherige Adresse nicht gefunden')
    if auftrag == 'pruefen':
        # Diagnose ohne Inhalte: Dateinamen, Zeichenzahl und Anzahl der Kennungen in beliebiger Schreibweise
        merke('ordner', ORDNER + ': ' + (', '.join(namen) or 'keine PHP-Datei'))
        for n in namen:
            t = hole(f, f'{ORDNER}/{n}').decode('utf-8', 'replace')
            merke('diagnose', f"{n}: {len(t)} Zeichen, Flow-Kennungen " + (', '.join(f'{a[:8]}×{t.lower().count(a.replace("-", "")) + t.lower().count(a)}' for a in sorted(ALT) if a in t.lower() or a.replace('-', '') in t.lower()) or 'keine')
                  + f", powerplatform×{t.count('powerplatform')}, sig×{t.count('sig=')}, workflows×{t.count('workflows')}, base64_decode×{t.count('base64_decode')}, require×{len(re.findall(r'(?:require|include)', t))}, Flow-Namen: "
                  + ', '.join(k for k in ('archiv_upload', 'archiv_api', 'folgetermin_12', 'folgetermin', 'body_key', 'fachhandel') if k in t))
            m = re.search(r"'archiv_upload'[^\n]{0,40}", t) or re.search(r"'archiv_upload'.{0,40}", t, re.S)
            if m: merke('form', re.sub(r'[A-Za-z0-9]{12,}', '…', re.sub(r'\s+', ' ', m[0])))
        # Liefert die Website irgendwo eine Flow-Adresse aus? (alle Seiten/Skripte der Live-Ordner lesen, nur zählen)
        muster = re.compile(r'[?&](?:amp;)?sig=[A-Za-z0-9%_\-]{20,}|/workflows/[0-9a-f]{32}/', re.I); geprueft = 0; treffer = []
        for d in ('', 'hetec-sales', 'fachhandel', 'fachhandel/hetec-sales', 'admin'):
            try: l = f.nlst(d or '.')
            except ftplib.Error: continue
            for n in l:
                n = n.rsplit('/', 1)[-1]
                if not re.search(r'\.(html?|m?js|json|webmanifest|css)$', n, re.I): continue
                try: t = hole(f, (d + '/' if d else '') + n).decode('utf-8', 'replace')
                except ftplib.Error: continue
                geprueft += 1
                if muster.search(t): treffer.append((d + '/' if d else '') + n)
        merke('oeffentlich', f'{geprueft} ausgelieferte Dateien geprüft, mit Flow-Adresse: ' + (', '.join(treffer) or 'keine'))
        for n in ('_hetec-sales/.htaccess', '_hetec-sales/config/.htaccess', '.htaccess'):
            try:
                t = hole(f, n).decode('utf-8', 'replace'); merke('schutz', n + ': ' + ('sperrt jeden Abruf' if re.search(r'Require all denied|Deny from all', t, re.I) and n != '.htaccess' else 'vorhanden' + (', nennt _hetec' if '_hetec' in t else '')))
            except ftplib.Error: merke('schutz', n + ': nicht vorhanden')
        # Fachhandel-Preise: Übertragung meldet seit 16.12. fehlende Zieldateien – woher liest die Live-App die Preise?
        try:
            for d in ('fachhandel', '.'):
                l = sorted(n.rsplit('/', 1)[-1] for n in f.nlst(d)); merke('ordner', f'{d}: {len(l)} Einträge, JSON: ' + (', '.join(n for n in l if n.endswith('.json')) or 'keine'))
            t = hole(f, 'fachhandel/index.html').decode('utf-8', 'replace')
            merke('preise-fachhandel', ' | '.join(sorted(set(re.findall(r"[^'\"`\s(]{0,30}(?:-preise|pixel-geraete)\.json", t)))) or 'keine Preisdatei im Quelltext')
            for n in ('telekom-tv-preise.json', 'pixel-geraete.json'): merke('abruf', f'fachhandel/{n}: HTTP {web("/fachhandel/" + n)[0]}, /{n}: HTTP {web("/" + n)[0]}')
        except Exception as e: merke('preise-fachhandel', type(e).__name__)
        st, t = web('/_hetec-sales/config/config-o2.php'); merke('abruf-konfiguration', f'direkter Aufruf der Konfigurationsdatei: HTTP {st}, Inhalt mit Adresse: ' + ('JA' if 'powerplatform' in t or 'sig=' in t else 'nein') + f' ({len(t)} Zeichen)')
        merke('ergebnis', 'nur gelesen, nichts verändert'); f.quit(); ende(True)
    if fehler: merke('umstellen', 'abgebrochen – nichts verändert'); f.quit(); ende(False)
    aend = {}
    for n, t in dateien.items():
        if n != 'config-o2.php': continue  # nur Produktiv; die alten Testumgebungen bekommen keine neuen Adressen
        x = t
        for a, u in neu.items(): x = rx(a).sub(lambda m, u=u: u, x)
        if x == t: continue
        with tempfile.NamedTemporaryFile('w', suffix='.php', encoding='utf-8', errors='surrogateescape', newline='') as tf:
            tf.write(x); tf.flush()
            if subprocess.run(['php', '-l', tf.name], capture_output=True).returncode: merke('syntax', f'{n}: Fehler – nichts verändert'); f.quit(); ende(False)
        aend[n] = (t.encode('utf-8', 'surrogateescape'), x.encode('utf-8', 'surrogateescape'), rechte(f, n))
    if not aend: merke('umstellen', 'nichts zu ändern'); f.quit(); ende(True)
    fertig = []
    def zurueck(grund):
        merke('umstellen', grund); g = verbinde()
        for n in fertig: lade(g, n, aend[n][0], aend[n][2])
        g.quit(); time.sleep(WARTEN); merke('ruecknahme', 'bisherige Konfiguration wiederhergestellt, Anwendung ' + ('gesund' if gesund() else 'NICHT gesund – bitte sofort prüfen')); ende(False)
    try:
        for n, (a, b, m) in aend.items(): fertig.append(n); lade(f, n, b, m)
    except Exception as e: zurueck('Hochladen fehlgeschlagen: ' + type(e).__name__)
    f.quit(); time.sleep(WARTEN)
    if not gesund(): zurueck('Anwendung antwortet nach der Umstellung nicht wie erwartet')
    merke('umstellen', f'{len(aend)} Konfigurationsdatei(en) umgestellt, Anwendung gesund'); ende(True)
except SystemExit: raise
except Exception as e: merke('fehler', type(e).__name__); ende(False)

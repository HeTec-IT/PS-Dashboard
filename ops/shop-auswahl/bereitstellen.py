#!/usr/bin/env python3
# HeTec Sales – Auslieferung geprüfter Änderungen (Shop-Auswahl 22.12.2026, Systemprüfung 22.12.2026): tauscht genau die Dateien des verschlüsselten Pakets aus.
#   pruefen       – nur lesend: Serverstand = geprüfter Ausgangsstand? Syntax? Anwendung gesund?
#   bereitstellen – prüfen, verschlüsselt sichern, austauschen (Server zuerst), nachprüfen; bei Fehler automatisch zurück.
#   zurueck       – letzte Sicherung wieder einspielen.
# Keine Datenbankänderung, keine Konfiguration. Zugangsdaten nur aus der Umgebung, nie in Ausgabe oder Status.
import ftplib, glob, hashlib, io, json, os, re, ssl, subprocess, sys, tarfile, tempfile, time, urllib.error, urllib.request
from datetime import datetime, timezone
U = os.environ.get; HIER = os.path.dirname(os.path.abspath(__file__))
HOST, PORT, SITE = U('SA_HOST', 'sxb1plzcpnl508182.prod.sxb1.secureserver.net'), int(U('SA_PORT', '21')), U('SA_SITE', 'https://ps.hetec-gmbh.de')
WARTEN = float(U('SA_WARTEN', '1')); LAUF = re.sub(r'\D', '', U('GITHUB_RUN_ID', '')) or 'lokal'
schritte = []; T = tempfile.mkdtemp(); os.chmod(T, 0o700)
def merke(s, t): schritte.append({'schritt': s, 'ergebnis': str(t)[:300]})
def ende(ok):
    json.dump({'lauf': LAUF, 'zeit': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), 'auftrag': auftrag, 'gesamt': 'ok' if ok else 'fehler', 'schritte': schritte},
              open(os.path.join(HIER, 'status.json'), 'w'), ensure_ascii=False, indent=1); sys.exit(0)
def h(b): return hashlib.sha256(b).hexdigest()
def ossl(*a, **k): return subprocess.run(['openssl', *a], check=True, capture_output=True, **k)
def oeffne(name):
    ossl('pkeyutl', '-decrypt', '-inkey', T + '/priv', '-pkeyopt', 'rsa_padding_mode:oaep', '-pkeyopt', 'rsa_oaep_md:sha256', '-in', f'{HIER}/{name}.key.enc', '-out', T + '/k')
    return ossl('enc', '-d', '-aes-256-cbc', '-pbkdf2', '-iter', '10000', '-md', 'sha256', '-pass', 'file:' + T + '/k', '-in', f'{HIER}/{name}.enc').stdout
def schliesse(b, name):
    open(T + '/k', 'w').write(os.urandom(32).hex()); open(T + '/roh', 'wb').write(b)
    ossl('enc', '-aes-256-cbc', '-pbkdf2', '-iter', '10000', '-md', 'sha256', '-pass', 'file:' + T + '/k', '-in', T + '/roh', '-out', f'{HIER}/{name}.enc')
    ossl('pkeyutl', '-encrypt', '-pubin', '-inkey', HIER + '/runner-pub.pem', '-pkeyopt', 'rsa_padding_mode:oaep', '-pkeyopt', 'rsa_oaep_md:sha256', '-in', T + '/k', '-out', f'{HIER}/{name}.key.enc')
def packe(d):
    p = io.BytesIO()
    with tarfile.open(fileobj=p, mode='w:gz') as t:
        for n, b in d.items(): i = tarfile.TarInfo(n); i.size = len(b); t.addfile(i, io.BytesIO(b))
    return p.getvalue()
def entpacke(b):
    with tarfile.open(fileobj=io.BytesIO(b)) as t: return {m.name: t.extractfile(m).read() for m in t.getmembers() if m.isfile()}
def verbinde():
    f = ftplib.FTP_TLS(context=ssl.create_default_context(cafile=U('SA_CAFILE') or None), timeout=90)
    f.connect(HOST, PORT); f.auth(); f.login(U('FTP_USERNAME', ''), U('FTP_PASSWORD', '')); f.prot_p(); f.set_pasv(True); return f
def hole(p):
    for i in range(3):
        try: b = bytearray(); FT[0].retrbinary('RETR ' + p, b.extend); return bytes(b)
        except (ftplib.error_perm,): raise
        except Exception:
            if i == 2: raise
            time.sleep(3 * WARTEN); FT[0] = verbinde()
def lade(p, b):  # erst Zwischenname, prüfen, dann umbenennen – nie ein halb geschriebener Stand
    ordner, n = p.rsplit('/', 1) if '/' in p else ('', p); tmp = (ordner + '/' if ordner else '') + f'.{n}.sa-{LAUF}'  # auch Dateien im Hauptordner (index.html, ps-stats.js)
    for i in range(3):
        try:
            FT[0].storbinary('STOR ' + tmp, io.BytesIO(b))
            if hole(tmp) != b: raise RuntimeError('Übertragung unvollständig')
            FT[0].rename(tmp, p); return
        except Exception:
            if i == 2: raise
            time.sleep(3 * WARTEN); FT[0] = verbinde()
def web(pfad, daten=None):
    q = urllib.request.Request(SITE + pfad + ('&' if '?' in pfad else '?') + 'p=%d' % (time.time() * 1000), data=daten, headers={'User-Agent': 'HeTec-Betrieb', 'Cache-Control': 'no-cache', **({'Content-Type': 'application/json'} if daten else {})})
    try:
        with urllib.request.urlopen(q, timeout=60) as r: return r.status, r.read()
    except urllib.error.HTTPError as e: return e.code, e.read(3000)
    except Exception: return 0, b''
def gesund(name, versuche=4):
    for i in range(versuche):
        s, t = web('/api/health'); n, _ = web('/api/platform/o2/me'); k, _ = web('/api/platform/fachhandel/me'); z, _ = web('/api/zk/o2/list', b'{}')
        if s == 200 and re.sub(rb'\s', b'', t) == b'{"ok":true}' and n == 401 and k == 401 and z == 401: merke(name, 'Anwendung gesund'); return True
        if i < versuche - 1: time.sleep(15 * WARTEN)
    art = 'Besucherprüfung des Hosters' if re.search(rb'One moment|wsidchk', t) else 'andere Antwort'
    merke(name, f'Anwendung antwortet nicht wie erwartet: health {s} ({art}), o2 {n}, Fachhandel {k}, zk {z}'); return False
def kopf(pfad):
    q = urllib.request.Request(SITE + pfad, headers={'User-Agent': 'HeTec-Betrieb', 'Accept-Encoding': 'gzip'})
    try:
        with urllib.request.urlopen(q, timeout=40) as r: return r.status, {a.lower(): b for a, b in r.headers.items()}, len(r.read())
    except urllib.error.HTTPError as e: return e.code, {a.lower(): b for a, b in e.headers.items()}, 0
    except Exception: return 0, {}, 0
def sicherheit():  # nur lesend, nur im Auftrag „pruefen“: Kopfzeilen und nicht öffentliche Pfade (keine Inhalte, keine Zugangsdaten)
    try:
        N = ['strict-transport-security', 'content-security-policy', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'permissions-policy', 'cache-control', 'content-encoding', 'server', 'x-powered-by']
        for name, pfad in (('kopfzeilen-seite', '/'), ('kopfzeilen-api', '/api/health'), ('kopfzeilen-datei', '/hetec-sales/hs.css')):
            s, k, n = kopf(pfad); merke(name, f'{s}, {n} Bytes übertragen; ' + '; '.join(f'{x}={k[x][:44]}' if x in k else f'{x}=–' for x in N[:5]))
            merke(name + '-2', '; '.join(f'{x}={k[x][:44]}' if x in k else f'{x}=–' for x in N[5:]))
        P = ['/_hetec-live/src/Api.php', '/_hetec-live/bootstrap.php', '/_hetec-sales/config/config-o2.php', '/_hetec-live/sql/', '/.git/HEAD', '/.env', '/api/core.php', '/api/', '/hetec-sales/', '/composer.json']
        merke('nicht-oeffentlich', ', '.join(f'{x}={kopf(x)[0]}' for x in P))
    except Exception as e: merke('sicherheit', 'nicht ermittelt (' + type(e).__name__ + ')')
def zuruecksetzen(alt, dateien):
    for p in reversed(dateien): lade(p, alt[p])
    gut = all(hole(p) == alt[p] for p in dateien); time.sleep(8 * WARTEN); g = gesund('ruecknahme-zustand', 6)
    merke('ruecknahme', 'bisheriger Stand vollständig wiederhergestellt' if gut and g else 'bitte sofort prüfen – Rücknahme nicht vollständig bestätigt')

auftrag = open(HIER + '/auftrag.txt', encoding='utf-8').readline().strip(); FT = [None]
if auftrag not in ('pruefen', 'bereitstellen', 'zurueck'): merke('auftrag', 'unbekannt'); ende(False)
geaendert = False; alt = {}; ziele = []
try:
    os.environ['KDF'] = f"{U('FTP_PASSWORD', '')}|{U('DB_PASSWORD', '')}|hetec-paket-v1"
    ossl('enc', '-d', '-aes-256-cbc', '-pbkdf2', '-iter', '600000', '-md', 'sha256', '-pass', 'env:KDF', '-in', HIER + '/runner-priv.enc', '-out', T + '/priv')
    paket = entpacke(oeffne('paket')); ziele = json.loads(paket['ziele.json']); merke('paket', f'entschlüsselt, {len(ziele)} Dateien')
    if not gesund('vorher'): merke('ergebnis', 'nichts verändert'); ende(False)
    FT[0] = verbinde(); pfade = [z['pfad'] for z in ziele]
    if auftrag == 'zurueck':
        alt = entpacke(oeffne(open(HIER + '/sicherung-aktuell.txt').read().strip())); zuruecksetzen(alt, pfade); ende('vollständig wiederhergestellt' in schritte[-1]['ergebnis'])
    neu = {}
    for z in ziele:
        p = z['pfad']; ist = hole(p); alt[p] = ist; neu[p] = paket['neu/' + z['datei']]; kurz = p.replace('_hetec-live/src/', '')
        if h(neu[p]) != z['neu']: merke('paket', 'Prüfsumme im Paket falsch'); ende(False)
        if h(ist) == z['neu']: merke('bestand', kurz + ': bereits aktuell')
        elif h(ist) == z['basis']: merke('bestand', kurz + ': entspricht dem geprüften Ausgangsstand')
        else: merke('bestand', kurz + ': weicht vom geprüften Ausgangsstand ab – nichts verändert'); ende(False)
        e = '.php' if p.endswith('.php') else '.js' if p.endswith('.js') else ''
        if e:
            open(T + '/s' + e, 'wb').write(neu[p])
            if subprocess.run(['php', '-l', T + '/s.php'] if e == '.php' else ['node', '--check', T + '/s.js'], capture_output=True).returncode: merke('syntax', kurz + ': fehlerhaft – nichts verändert'); ende(False)
    merke('syntax', 'fehlerfrei')
    if auftrag == 'pruefen': sicherheit(); ende(True)
    schliesse(packe(alt), 'sicherung-' + LAUF); open(HIER + '/sicherung-aktuell.txt', 'w').write('sicherung-' + LAUF + '\n'); merke('sicherung', f'{len(alt)} Dateien verschlüsselt gesichert')
    geaendert = True; stufe = ''
    for z in ziele:
        if stufe and stufe != z['stufe']:
            time.sleep((70 if stufe == 'server' else 1) * WARTEN)  # Programm-Zwischenspeicher des Webservers
            if stufe == 'server' and not gesund('nach-server'): raise RuntimeError('Zustand nach Serverdatei')
        stufe = z['stufe']; lade(z['pfad'], neu[z['pfad']])
    merke('austausch', f'{len(ziele)} Dateien ausgetauscht')
    for z in ziele:
        p = z['pfad']
        if h(hole(p)) != z['neu']: raise RuntimeError('Datei auf dem Server stimmt nicht')
        if not p.startswith('_'):
            for i in range(5):
                s, b = web('/' + p)
                if s == 200 and h(b) == z['neu']: break
                time.sleep(12 * WARTEN)
            else: raise RuntimeError('Website liefert nicht die neue Datei')
    merke('nachpruefung', 'alle Dateien stimmen, Website liefert sie aus')
    if not gesund('nachher'): raise RuntimeError('Zustand')
    time.sleep(70 * WARTEN)
    if not gesund('nachher-2'): raise RuntimeError('Zustand')
    ende(True)
except SystemExit: raise
except Exception as e:
    merke('fehler', type(e).__name__ + (': ' + str(e) if isinstance(e, RuntimeError) else ''))
    if geaendert:
        try: FT[0] = verbinde(); zuruecksetzen(alt, [z['pfad'] for z in ziele])
        except Exception as x: merke('ruecknahme', 'FEHLGESCHLAGEN (' + type(x).__name__ + ') – bitte sofort prüfen')
    ende(False)
finally: subprocess.run(['rm', '-rf', T])

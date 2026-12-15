#!/usr/bin/env python3
# HeTec Sales – Phase 0 (Auftrag Diego 15.12.2026): Produktivstand NUR LESEND erfassen.
# - Liest per FTPS ausschließlich Programmdateien (Code, Manifeste, .htaccess); keine Dokumente, Bilder, SQL, Logs.
# - Verzeichnisse, die Daten enthalten könnten (Archiv, Upload, Cache, Log, Sicherung ...), werden nur gezählt, nie heruntergeladen;
#   deren Datei- und Unterordnernamen erscheinen nirgends.
# - JSON wird vor der Übernahme auf personenbezogene Muster geprüft und sonst nur gezählt.
# - Zugangsdaten werden geschwärzt; zusätzlich harte Prüfung gegen die bekannten Secrets (Abbruch, falls etwas durchrutscht).
# - Ausgabe: /tmp/p0/out (wird danach im Workflow für den Empfängerschlüssel verschlüsselt). Keine Schreibzugriffe auf den Server.
import ftplib, ssl, os, re, sys, json, time, hashlib, socket, posixpath, urllib.request

HOST = os.environ.get('P0_HOST', 'sxb1plzcpnl508182.prod.sxb1.secureserver.net')
SITE = os.environ.get('P0_SITE', 'https://ps.hetec-gmbh.de')
USER = os.environ.get('FTP_USERNAME', ''); PW = os.environ.get('FTP_PASSWORD', ''); DBPW = os.environ.get('DB_PASSWORD', '')
OUT = '/tmp/p0/out'; os.makedirs(OUT + '/server', exist_ok=True)

CODE_EXT = {'.php', '.js', '.mjs', '.cjs', '.css', '.html', '.htm', '.webmanifest', '.json', '.sh', '.py', '.ini'}
CODE_NAMES = {'.htaccess', '.user.ini', 'manifest.json', 'sw.js'}
SENSIBEL = re.compile(r'^(?:\.|uploads?$|logs?$|tmp$|temp$|caches?$|sessions?$|exports?$|data$|storage$|bilder$|images?$|img$|fotos?$|media$|mails?$|privat|private$|vendor$|node_modules$|cgi-bin$|ssl$|etc$|pdfs?$|dokumente?$)|archiv|backup|sicherung|^daten|queue|^kunden?$|kundendaten', re.I)
MAX_BYTES = 8_000_000; MAX_ENTRIES = 40000; T0 = time.time()

stats = {}      # Zusammenfassung je Verzeichnis-Präfix (max. 2 Ebenen) und Endung – nur Zahlen
dateien = []    # übernommene Programmdateien
ausgelassen = []  # Programmdateien, die bewusst nicht übernommen wurden (Pfad nur, wenn ungefährlich)
eintraege = 0

def zaehle(pfad, ext, groesse):
    teile = [t for t in pfad.split('/') if t][:2]
    k = '/' + '/'.join(teile[:-1] if len(teile) > 1 else []) if pfad.count('/') > 1 else '/'
    key = f'{k}|{ext or "(ohne)"}'
    s = stats.setdefault(key, [0, 0]); s[0] += 1; s[1] += int(groesse or 0)

def verbinde():
    ctx = ssl.create_default_context(cafile=os.environ.get('P0_CAFILE') or None)
    f = ftplib.FTP_TLS(context=ctx, timeout=90)
    f.connect(HOST, int(os.environ.get('P0_PORT', '21'))); f.auth(); f.login(USER, PW); f.prot_p(); f.set_pasv(True)
    return f

ftp = verbinde()

def liste(pfad):
    try:
        return [(n, facts) for n, facts in ftp.mlsd(pfad, facts=['type', 'size', 'modify']) if n not in ('.', '..')]
    except ftplib.error_perm as e:
        if str(e)[:3] not in ('500', '501', '502', '504'): return None
    erg = []   # Rückfall ohne MLSD: NLST + CWD/SIZE
    try: namen = ftp.nlst(pfad)
    except ftplib.error_perm: return None
    for n in namen:
        n = posixpath.basename(n.rstrip('/'))
        if n in ('.', '..', ''): continue
        voll = posixpath.join(pfad, n)
        try: ftp.cwd(voll); ftp.cwd('/'); erg.append((n, {'type': 'dir'}))
        except ftplib.error_perm:
            try: erg.append((n, {'type': 'file', 'size': ftp.size(voll) or 0}))
            except ftplib.error_perm: pass
    return erg

NUR = [x.strip().strip('/') for x in os.environ.get('P0_NUR', '').split(',') if x.strip()]
oberverzeichnisse = []

def gehe(pfad, sensibel_vorfahr=None):
    global eintraege
    if eintraege > MAX_ENTRIES or time.time() - T0 > 900: return
    eintraege += 1
    eintr = liste(pfad)
    if eintr is None: return
    for name, facts in eintr:
        voll = posixpath.join(pfad, name)
        typ = facts.get('type', '')
        if typ == 'dir':
            if pfad == '/': oberverzeichnisse.append(name if not SENSIBEL.search(name) else '(geschützter Ordner)')
            if pfad == '/' and NUR and name not in NUR: continue
            sens = sensibel_vorfahr or (voll if SENSIBEL.search(name) else None)
            gehe(voll, sens)
            continue
        if typ != 'file': continue
        ext = os.path.splitext(name)[1].lower()
        groesse = int(facts.get('size', 0) or 0)
        if sensibel_vorfahr:
            zaehle(sensibel_vorfahr + '/…', ext, groesse); continue
        zaehle(voll, ext, groesse)
        if (ext in CODE_EXT or name in CODE_NAMES) and groesse <= MAX_BYTES:
            dateien.append((voll, groesse, facts.get('modify', '')))
        elif ext in CODE_EXT:
            ausgelassen.append({'pfad': voll, 'grund': 'zu groß', 'bytes': groesse})

gehe('/')

PII = [re.compile(r'(?<![\d.])0\d{2,4}[ /-]?\d{5,8}(?![\d.])'),
       re.compile(r'[A-Za-z0-9._%+-]+@(?!hetec-gmbh\.de)[A-Za-z0-9.-]+\.[a-z]{2,}', re.I),
       re.compile(r'"(kunde|kundenname|vorname|nachname|rufnummer|telefon|geburtsdatum|iban|anschrift|strasse)"\s*:', re.I)]
SCHWAERZE = [
    (re.compile(r'''((?:pass|pwd|kennwort|secret|token|salt|pepper|apikey|api_key|client_?secret|private_?key|schluessel|signatur)[A-Za-z0-9_]*['"]?\s*(?:=>|=|,|:)\s*)(['"])([^'"\n]{4,})\2''', re.I), lambda m: f'{m.group(1)}{m.group(2)}<entfernt:{len(m.group(3))}>{m.group(2)}'),
    (re.compile(r'([?&]sig=)[A-Za-z0-9%_\-]{10,}'), r'\1<entfernt>'),
    (re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----'), '<privater Schlüssel entfernt>'),
]
geheim = [g for g in (PW, DBPW, USER) if g and len(g) >= 4]

uebernommen = []; geschwaerzt = []
ftp.quit()
import threading, concurrent.futures as cf
lokal = threading.local()
def hole(voll):
    for versuch in range(3):
        try:
            if not getattr(lokal, 'f', None): lokal.f = verbinde()
            b = bytearray(); lokal.f.retrbinary('RETR ' + voll, b.extend); return bytes(b)
        except (ftplib.error_temp, ftplib.error_perm, OSError, EOFError, socket.timeout):
            try: lokal.f.close()
            except Exception: pass
            lokal.f = None; time.sleep(2)
    return None
def verarbeite(eintrag):
    voll, groesse, mod = eintrag
    roh = hole(voll)
    if roh is None: return ('aus', {'pfad': voll, 'grund': 'nicht lesbar'})
    sha = hashlib.sha256(roh).hexdigest(); text = roh.decode('utf-8', errors='surrogateescape')
    if voll.lower().endswith('.json') and any(p.search(text) for p in PII):
        return ('aus', {'pfad': voll, 'grund': 'JSON mit möglichen personenbezogenen Daten – nicht übernommen', 'bytes': groesse})
    neu = text
    konfig = bool(re.search(r'(/config/|config[^/]*\.php$|geheim|secret|\.env$|\.ini$|\.htaccess$)', voll, re.I))
    for i, (rx, ers) in enumerate(SCHWAERZE):
        if i == 0 and not konfig: continue
        neu = rx.sub(ers, neu)
    for g in geheim: neu = neu.replace(g, '<entfernt>')
    ziel = OUT + '/server' + voll; os.makedirs(os.path.dirname(ziel), exist_ok=True)
    with open(ziel, 'wb') as fh: fh.write(neu.encode('utf-8', errors='surrogateescape'))
    return ('ok', {'pfad': voll, 'bytes': groesse, 'geaendert': mod, 'sha256_server': sha, 'geschwaerzt': neu != text})
with cf.ThreadPoolExecutor(max_workers=int(os.environ.get('P0_PARALLEL', '4'))) as ex:
    for art, d in ex.map(verarbeite, dateien):
        if art == 'ok':
            uebernommen.append(d)
            if d['geschwaerzt']: geschwaerzt.append(d['pfad'])
        else: ausgelassen.append(d)

# HTTP-Kopfzeilen nur für statische Dateien und eine feste Liste ungefährlicher Adressen (GET ohne Anmeldung, keine PHP-Endpunkte außer Health/Netz)
def kopf(url, methode='HEAD'):
    req = urllib.request.Request(url, method=methode, headers={'User-Agent': 'HeTec-Phase0-Pruefung'})
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return {'status': r.status, 'kopf': {k: v for k, v in r.headers.items() if k.lower() not in ('set-cookie',)}, 'set_cookie_namen': [c.split('=')[0] for c in r.headers.get_all('Set-Cookie') or []]}
    except urllib.error.HTTPError as e:
        return {'status': e.code, 'kopf': {k: v for k, v in e.headers.items() if k.lower() not in ('set-cookie',)}, 'set_cookie_namen': [c.split('=')[0] for c in e.headers.get_all('Set-Cookie') or []]}
    except Exception as e:
        return {'fehler': type(e).__name__}

statisch = [u['pfad'] for u in uebernommen if re.search(r'\.(js|mjs|css|html?|webmanifest)$', u['pfad'], re.I) and not re.search(r'/(\.|ops/|tests?/)', u['pfad'])]
verz = sorted({posixpath.dirname(p).rstrip('/') + '/' for p in statisch} | {'/'})
heads = {}
for p in sorted(set(statisch))[:600] + verz[:200]:
    heads[p] = kopf(SITE + p)
for p in ['/api/health', '/api/platform/o2/netz', '/api/platform/fh/netz', '/api/platform/o2/me', '/api/me']:
    heads['GET ' + p] = kopf(SITE + p, 'GET')

json.dump({'zeit': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'host': 'DomainFactory (FTPS, nur lesend)',
           'eintraege_durchsucht': eintraege, 'oberverzeichnisse': sorted(oberverzeichnisse), 'uebernommen': uebernommen, 'ausgelassen': ausgelassen, 'geschwaerzt': geschwaerzt,
           'zusammenfassung': {k: {'dateien': v[0], 'bytes': v[1]} for k, v in sorted(stats.items())}},
          open(OUT + '/inventar.json', 'w'), ensure_ascii=False, indent=1)
json.dump(heads, open(OUT + '/http-kopfzeilen.json', 'w'), ensure_ascii=False, indent=1)

# harte Abschlussprüfung: kein bekanntes Secret darf in der Ausgabe stehen
for wurzel, _, namen in os.walk(OUT):
    for n in namen:
        daten = open(os.path.join(wurzel, n), 'rb').read()
        for g in geheim:
            if g.encode() in daten:
                print('ABBRUCH: Zugangsdaten in Ausgabe gefunden'); sys.exit(3)
print(f'ok: {len(uebernommen)} Dateien übernommen, {len(ausgelassen)} ausgelassen, {len(geschwaerzt)} geschwärzt, {eintraege} Verzeichnisse')

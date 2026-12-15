#!/usr/bin/env python3
# Schwärzt Zugangsdaten in einem entpackten Bereitstellungspaket (gleiche Regeln wie export.py) und bricht ab,
# falls danach noch eines der bekannten Secrets vorkommt. Aufruf: schwaerze.py <verzeichnis>
import os, re, sys
REGELN = [
    (re.compile(r'''((?:pass|pwd|kennwort|secret|token|salt|pepper|apikey|api_key|client_?secret|private_?key|schluessel|signatur)[A-Za-z0-9_]*['"]?\s*(?:=>|=|,|:)\s*)(['"])([^'"\n]{4,})\2''', re.I), lambda m: f'{m.group(1)}{m.group(2)}<entfernt:{len(m.group(3))}>{m.group(2)}'),
    (re.compile(r'([?&]sig=)[A-Za-z0-9%_\-]{10,}'), r'\1<entfernt>'),
    (re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----'), '<privater Schlüssel entfernt>'),
]
geheim = [g for g in (os.environ.get('FTP_PASSWORD', ''), os.environ.get('DB_PASSWORD', ''), os.environ.get('FTP_USERNAME', '')) if len(g) >= 4]
n = 0
for wurzel, _, namen in os.walk(sys.argv[1]):
    for name in namen:
        p = os.path.join(wurzel, name)
        roh = open(p, 'rb').read()
        if b'\x00' in roh[:4096]:
            if any(g.encode() in roh for g in geheim): os.remove(p)
            continue
        t = roh.decode('utf-8', errors='surrogateescape'); neu = t
        konfig = bool(re.search(r'(/config/|config[^/]*\.php$|geheim|secret|\.env$|\.ini$|\.htaccess$|live-config|sales-deploy)', p, re.I))
        for i, (rx, ers) in enumerate(REGELN):
            if i == 0 and not konfig: continue
            neu = rx.sub(ers, neu)
        for g in geheim: neu = neu.replace(g, '<entfernt>')
        if neu != t:
            n += 1; open(p, 'wb').write(neu.encode('utf-8', errors='surrogateescape'))
for wurzel, _, namen in os.walk(sys.argv[1]):
    for name in namen:
        roh = open(os.path.join(wurzel, name), 'rb').read()
        if any(g.encode() in roh for g in geheim): print('ABBRUCH: Secret im Paket'); sys.exit(3)
print(f'geschwärzt: {n} Dateien')

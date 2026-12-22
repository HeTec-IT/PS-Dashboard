#!/usr/bin/env python3
# NUR LESEND: holt den Programmstand (PHP/JS/CSS/HTML/SQL) per FTPS und legt ihn verschlüsselt ab. Kein Klartext in Ausgabe oder Status.
import ftplib, io, json, os, re, ssl, subprocess, sys, tarfile, tempfile
U = os.environ.get; HIER = os.path.dirname(os.path.abspath(__file__))
HOST = 'sxb1plzcpnl508182.prod.sxb1.secureserver.net'
ORDNER = re.compile(r'^(_hetec-live|_hetec-sales|hetec-sales|fachhandel|api|admin|o2)$')
NICHT = re.compile(r'^(config|konfig.*|logs?|protokolle?|storage|sessions?|cache|tmp|temp|uploads?|daten|data|backup.*|sicherung.*|archiv|pdf|node_modules|ocr|logos|\.git|\.well-known|cgi-bin)$', re.I)
ENDUNG = re.compile(r'(\.(php|js|mjs|css|html|sql|webmanifest)|(^|/)\.htaccess|composer\.json)$', re.I)
st = {'lauf': U('GITHUB_RUN_ID', 'lokal'), 'gesamt': 'fehler'}
def ende():
    json.dump(st, open(os.path.join(HIER, 'export-status.json'), 'w'), ensure_ascii=False, indent=1); sys.exit(0)
try:
    f = ftplib.FTP_TLS(context=ssl.create_default_context(), timeout=90)
    f.connect(HOST, 21); f.auth(); f.login(U('FTP_USERNAME', ''), U('FTP_PASSWORD', '')); f.prot_p(); f.set_pasv(True)
    liste, dateien, uebersprungen, summe = [], [], [], 0
    def lies(p):
        z = []; f.retrlines('LIST -a ' + p if p else 'LIST -a', z.append); e = []
        for l in z:
            t = l.split(None, 8)
            if len(t) == 9 and t[8] not in ('.', '..') and l[0] in 'd-': e.append((l[0] == 'd', t[8], int(t[4]) if t[4].isdigit() else 0))
        return e
    def gehe(p, tiefe):
        for d, n, g in lies(p):
            q = f'{p}/{n}' if p else n
            if d:
                if not p and not ORDNER.match(n): uebersprungen.append(q + '/'); continue
                if NICHT.match(n) or tiefe > 9: uebersprungen.append(q + '/'); continue
                gehe(q, tiefe + 1)
            else:
                liste.append((g, q))
                if ENDUNG.search(q) and g < 6_000_000 and not re.search(r'(config|secret|passw|\.env)', n, re.I): dateien.append((g, q))
    gehe('', 0)
    geheim = [g.encode() for g in (U('FTP_PASSWORD', ''), U('DB_PASSWORD', ''), U('FTP_USERNAME', '')) if len(g) >= 4]
    puffer = io.BytesIO(); tar = tarfile.open(fileobj=puffer, mode='w:gz'); verworfen = []
    def lege(name, b): i = tarfile.TarInfo(name); i.size = len(b); tar.addfile(i, io.BytesIO(b))
    for g, q in dateien:
        if summe + g > 60_000_000: verworfen.append(q); continue
        b = bytearray(); f.retrbinary('RETR ' + q, b.extend); b = bytes(b); summe += len(b)
        if any(x in b for x in geheim): verworfen.append(q); continue
        lege('server/' + q, b)
    lege('liste.txt', '\n'.join(f'{g:>10} {q}' for g, q in sorted(liste, key=lambda x: x[1])).encode())
    lege('uebersprungen.txt', '\n'.join(uebersprungen + ['verworfen: ' + v for v in verworfen]).encode()); tar.close(); f.quit()
    with tempfile.TemporaryDirectory() as t:
        k, r = t + '/k', t + '/r'; open(r, 'wb').write(puffer.getvalue())
        open(k, 'w').write(os.urandom(32).hex())
        subprocess.run(['openssl', 'enc', '-aes-256-cbc', '-pbkdf2', '-iter', '100000', '-md', 'sha256', '-pass', 'file:' + k, '-in', r, '-out', HIER + '/export.enc'], check=True)
        subprocess.run(['openssl', 'pkeyutl', '-encrypt', '-pubin', '-inkey', HIER + '/empfaenger-pub.pem', '-pkeyopt', 'rsa_padding_mode:oaep', '-pkeyopt', 'rsa_oaep_md:sha256', '-in', k, '-out', HIER + '/export.key.enc'], check=True)
    st.update(gesamt='ok', dateien=len(dateien), verworfen=len(verworfen), bytes=summe)
except Exception as e: st['fehler'] = type(e).__name__
ende()

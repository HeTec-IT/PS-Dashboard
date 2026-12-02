#!/usr/bin/env python3
"""
DomainFactory-Verbindungsdiagnose (nur lesend). Läuft in GitHub Actions mit den vorhandenen Secrets.
Ergebnis wird mit dem öffentlichen Schlüssel ops/ergebnis-empfaenger.pem VERSCHLÜSSELT (CMS/AES-256) und als Datei
committet – im öffentlichen Protokoll erscheint nichts außer „fertig“. Keine Zugangsdaten im Ergebnis.
Keine unverschlüsselte Verbindung: FTP nur mit erzwungenem TLS + Zertifikats- und Hostnamenprüfung; MySQL nur mit
VERIFY_IDENTITY; SSH nur Abruf des Hostschlüssels (keine Anmeldung, da Schlüssel noch nicht von der IT bestätigt).
"""
import json, os, socket, ssl, subprocess, datetime, re

E = os.environ
R = {"zeit": datetime.datetime.now(datetime.timezone.utc).isoformat(), "secrets": {}, "dns": {}, "ports": {}, "tls_ftp": {}, "ftps": [], "sftp": {}, "https": {}, "db": {}}
NAMES = ["FTP_SERVER", "FTP_HOST", "FTP_USERNAME", "FTP_USER", "FTP_PASSWORD", "FTP_PORT", "SFTP_HOST", "SFTP_USER", "SFTP_PASSWORD",
         "DB_HOST", "DB_PORT", "DB_NAME", "DB_USER", "DB_PASSWORD"]
for n in NAMES:
    R["secrets"][n] = bool(E.get(n, "").strip())

def first(*ks):
    for k in ks:
        v = E.get(k, "").strip()
        if v: return v
    return ""

FTP_HOST = re.sub(r"^(ftps?|sftp)://", "", first("FTP_SERVER", "FTP_HOST")).strip("/").split(":")[0]
FTP_USER = first("FTP_USERNAME", "FTP_USER")
FTP_PASS = first("FTP_PASSWORD")
DB_HOST, DB_PORT = first("DB_HOST"), int(first("DB_PORT") or 3306)
R["ftp_host_form"] = ("leer" if not FTP_HOST else ("IP" if re.match(r"^\d+\.\d+\.\d+\.\d+$", FTP_HOST) else ("endet auf .dummy" if FTP_HOST.endswith(".dummy") else "Hostname")))
R["ftp_host_gleich_bekannt"] = FTP_HOST in ("ftp.df-461225.dummy", "92.205.174.201")
R["db_host_form"] = ("leer" if not DB_HOST else ("IP" if re.match(r"^\d+\.\d+\.\d+\.\d+$", DB_HOST) else ("localhost" if DB_HOST in ("localhost", "127.0.0.1") else "Hostname")))
R["db_host_ist_bekannte_ip"] = DB_HOST == "92.205.174.201"

def resolve(h):
    try: return sorted({a[4][0] for a in socket.getaddrinfo(h, None, socket.AF_INET)})
    except Exception as e: return "nicht auflösbar"

cands = [h for h in [FTP_HOST, "ps.hetec-gmbh.de", "hetec-gmbh.de", "ftp.hetec-gmbh.de", "www.hetec-gmbh.de"] if h]
for h in cands:
    R["dns"][h if h != FTP_HOST else "<FTP_SERVER>"] = resolve(h)

def port(h, p):
    try:
        with socket.create_connection((h, p), timeout=8): return "offen"
    except Exception as e: return "zu/gefiltert"

hosts = {"92.205.174.201": "92.205.174.201"}
if FTP_HOST and isinstance(resolve(FTP_HOST), list): hosts["<FTP_SERVER>"] = FTP_HOST
if DB_HOST and DB_HOST not in ("localhost", "127.0.0.1"): hosts["<DB_HOST>"] = DB_HOST
for label, h in hosts.items():
    R["ports"][label] = {str(p): port(h, p) for p in (21, 22, 990, 3306)}

# Zertifikat des FTP-Servers (explizites TLS über AUTH TLS) – nur Auslesen
def ftp_cert(host, sni):
    try:
        out = subprocess.run(["openssl", "s_client", "-starttls", "ftp", "-connect", f"{host}:21", "-servername", sni, "-showcerts", "-verify_return_error"],
                             input=b"", capture_output=True, timeout=25)
        txt = out.stdout.decode(errors="ignore") + out.stderr.decode(errors="ignore")
        pem = re.search(r"-----BEGIN CERTIFICATE-----.+?-----END CERTIFICATE-----", txt, re.S)
        info = {}
        if pem:
            x = subprocess.run(["openssl", "x509", "-noout", "-subject", "-issuer", "-enddate", "-ext", "subjectAltName"], input=pem.group(0).encode(), capture_output=True).stdout.decode()
            info["subject"] = re.search(r"subject=(.*)", x).group(1).strip() if "subject=" in x else ""
            info["issuer"] = re.search(r"issuer=(.*)", x).group(1).strip() if "issuer=" in x else ""
            info["gueltig_bis"] = re.search(r"notAfter=(.*)", x).group(1).strip() if "notAfter=" in x else ""
            info["san"] = re.findall(r"DNS:([^,\s]+)", x)
        m = re.search(r"Verify return code: (\d+) \(([^)]*)\)", txt)
        info["kette_gueltig"] = (m.group(1) == "0") if m else False
        info["pruefmeldung"] = m.group(2) if m else "kein TLS-Handshake"
        return info
    except Exception as e:
        return {"fehler": type(e).__name__}

target = FTP_HOST if FTP_HOST and isinstance(resolve(FTP_HOST), list) else "92.205.174.201"
R["tls_ftp"] = ftp_cert(target, target)

def ftps_try(name):
    if not (FTP_USER and FTP_PASS): return {"name": name, "ergebnis": "keine Zugangsdaten"}
    cmd = ("set ftp:ssl-force true; set ftp:ssl-protect-data true; set ftp:ssl-protect-list true; set ssl:verify-certificate true; "
           "set ssl:check-hostname true; set ftp:passive-mode true; set net:max-retries 1; set net:timeout 20; set cmd:fail-exit true; "
           "cls -1 -F --sort=name /; set cmd:fail-exit false; echo ---public_html---; cls -1 -F --sort=name /public_html/ ; bye")
    try:
        p = subprocess.run(["lftp", "-u", f"{FTP_USER},{FTP_PASS}", "-e", cmd, f"ftp://{name}:{int(first('FTP_PORT') or 21)}"], capture_output=True, timeout=60)
        out = p.stdout.decode(errors="ignore"); err = p.stderr.decode(errors="ignore")
        err = err.replace(FTP_PASS, "***").replace(FTP_USER, "<user>")
        if p.returncode == 0 or ("---public_html---" in out):
            entries = [l.strip() for l in out.splitlines() if l.strip()][:60]
            return {"name": name if name != FTP_HOST else "<FTP_SERVER>", "ergebnis": "ERFOLG (TLS + Zertifikat + Hostname geprüft)", "wurzel": entries}
        return {"name": name if name != FTP_HOST else "<FTP_SERVER>", "ergebnis": "fehlgeschlagen", "meldung": err.strip()[-300:]}
    except Exception as e:
        return {"name": name, "ergebnis": "Fehler " + type(e).__name__}

# Servername ermitteln (Reverse-DNS, Begrüßungszeilen), damit TLS gegen den RICHTIGEN Namen geprüft werden kann
extra = []
try:
    ptr = socket.gethostbyaddr("92.205.174.201")[0]; R["reverse_dns"] = ptr; extra.append(ptr)
except Exception as e:
    R["reverse_dns"] = "keiner"
def banner(p, send=None):
    try:
        with socket.create_connection(("92.205.174.201", p), timeout=8) as c:
            c.settimeout(8)
            if send: c.sendall(send)
            return c.recv(400).decode(errors="ignore").strip()
    except Exception as e:
        return ""
for p in (21, 22, 25, 587):
    b = banner(p)
    R.setdefault("banner", {})[str(p)] = b[:160]
    extra += re.findall(r"[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.secureserver\.net", re.sub(r"(^|\n)\d{3}[- ]", r"\1", b))
wild = [x[2:] for x in R["tls_ftp"].get("san", []) if x.startswith("*.")]
R["kandidaten"] = []
for x in dict.fromkeys(extra):
    ok_wild = any(x.endswith("." + w) and x.count(".") == w.count(".") + 1 for w in wild) or x in R["tls_ftp"].get("san", [])
    R["kandidaten"].append({"name": x, "passt_zum_zertifikat": ok_wild, "ip": resolve(x)})

tried = []
for n in [c["name"] for c in R["kandidaten"] if c["passt_zum_zertifikat"]] + [FTP_HOST] + R["tls_ftp"].get("san", []):
    if not n or n.startswith("*.") or n in tried: continue
    ips = resolve(n)
    if n != FTP_HOST and (not isinstance(ips, list) or "92.205.174.201" not in ips):
        R["ftps"].append({"name": n, "ergebnis": "übersprungen (zeigt nicht auf denselben Server)", "ips": ips}); continue
    tried.append(n)
    r = ftps_try(n); R["ftps"].append(r)
    if r["ergebnis"].startswith("ERFOLG"): break
    if len(tried) >= 4: break

# SSH-Hostschlüssel nur abrufen (zur Bestätigung durch die IT), keine Anmeldung
for label, h in [("92.205.174.201", "92.205.174.201")] + ([("<FTP_SERVER>", FTP_HOST)] if FTP_HOST and isinstance(resolve(FTP_HOST), list) else []):
    try:
        ks = subprocess.run(["ssh-keyscan", "-T", "8", "-p", "22", h], capture_output=True, timeout=20).stdout.decode()
        fps = []
        if ks.strip():
            fp = subprocess.run(["ssh-keygen", "-lf", "-"], input=ks.encode(), capture_output=True).stdout.decode()
            fps = [l.split(" ")[1] + " " + l.split(" ")[-1] for l in fp.splitlines() if l.strip()]
        R["sftp"][label] = fps or "kein SSH-Dienst erreichbar"
    except Exception as e:
        R["sftp"][label] = "Fehler " + type(e).__name__

# HTTPS der Ziel-Domain
for u in ["https://ps.hetec-gmbh.de/", "https://ps.hetec-gmbh.de/o2-test/"]:
    try:
        import urllib.request
        ctx = ssl.create_default_context()
        req = urllib.request.Request(u, method="GET", headers={"User-Agent": "HeTec-Diagnose"})
        try:
            with urllib.request.urlopen(req, timeout=15, context=ctx) as r:
                R["https"][u] = {"status": r.status, "server": r.headers.get("Server", ""), "x_powered_by": r.headers.get("X-Powered-By", ""), "zertifikat": "gültig"}
        except urllib.error.HTTPError as e:
            R["https"][u] = {"status": e.code, "server": e.headers.get("Server", ""), "x_powered_by": e.headers.get("X-Powered-By", ""), "zertifikat": "gültig"}
    except ssl.SSLError as e:
        R["https"][u] = {"zertifikat": "UNGÜLTIG: " + str(e)[:120]}
    except Exception as e:
        R["https"][u] = {"fehler": type(e).__name__ + ": " + str(e)[:120]}

# Datenbank direkt (nur mit Zertifikatsprüfung) – sonst erfolgt der Test später auf dem Webserver (localhost)
if DB_HOST and DB_HOST not in ("localhost", "127.0.0.1") and port(DB_HOST, DB_PORT) == "offen":
    p = subprocess.run(["mysql", f"--host={DB_HOST}", f"--port={DB_PORT}", f"--user={first('DB_USER')}", f"--password={first('DB_PASSWORD')}",
                        "--ssl-mode=VERIFY_IDENTITY", "--ssl-ca=/etc/ssl/certs/ca-certificates.crt", "--connect-timeout=10", "-N", "-e",
                        "SELECT VERSION(), DATABASE(), (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE())", first("DB_NAME")],
                       capture_output=True, timeout=30)
    if p.returncode == 0:
        v = p.stdout.decode().split("\t")
        R["db"] = {"direkt_tls": "ERFOLG", "version": v[0].strip() if v else "", "tabellen": v[2].strip() if len(v) > 2 else ""}
    else:
        msg = p.stderr.decode(errors="ignore")
        for s in (first("DB_PASSWORD"), first("DB_USER"), DB_HOST):
            if s: msg = msg.replace(s, "***")
        R["db"] = {"direkt_tls": "nicht möglich", "meldung": msg.strip()[-250:]}
else:
    R["db"] = {"direkt_tls": "Port nicht erreichbar oder localhost → Test auf dem Webserver"}

open("ergebnis.json", "w").write(json.dumps(R, ensure_ascii=False, indent=2))
print("fertig")

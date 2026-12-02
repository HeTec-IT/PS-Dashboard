#!/bin/bash
# Schonende Prüfung: EINE FTPS-Sitzung (TLS erzwungen, Zertifikat + Hostname geprüft), nur Verzeichnisübersicht.
# Keine Portscans (die Hosting-Firewall sperrt sonst die IP des GitHub-Rechners).
set -u
H="sxb1plzcpnl508182.prod.sxb1.secureserver.net"
OUT=ergebnis.json
L=$(lftp -u "$FTP_USERNAME","$FTP_PASSWORD" -e "set ftp:ssl-force true; set ftp:ssl-protect-data true; set ftp:ssl-protect-list true; set ssl:verify-certificate true; set ssl:check-hostname true; set ftp:passive-mode true; set net:max-retries 1; set net:timeout 25; set cmd:fail-exit false; pwd; echo ===; cls -1 -F -a /; echo ===; cls -1 -F -a /*/ ; bye" "ftp://$H:21" 2>&1 | sed "s/$FTP_PASSWORD/***/g" | head -150)
python3 - "$L" <<'PY' > $OUT
import json, sys
print(json.dumps({"probe": sys.argv[1]}, ensure_ascii=False))
PY
echo fertig

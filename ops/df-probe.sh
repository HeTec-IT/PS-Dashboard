#!/bin/bash
# Schonende Prüfung (eine FTPS-Sitzung je Schritt, TLS + Zertifikat + Hostname geprüft):
# Ist das FTP-Wurzelverzeichnis das Webverzeichnis von ps.hetec-gmbh.de? Marker hochladen → per HTTPS abrufen → löschen.
set -u
H="sxb1plzcpnl508182.prod.sxb1.secureserver.net"
M="hetec-marker-$(openssl rand -hex 8).txt"; echo "hetec" > "/tmp/$M"
F() { lftp -u "$FTP_USERNAME","$FTP_PASSWORD" -e "set ftp:ssl-force true; set ftp:ssl-protect-data true; set ftp:ssl-protect-list true; set ssl:verify-certificate true; set ssl:check-hostname true; set ftp:passive-mode true; set net:max-retries 1; set net:timeout 25; set cmd:fail-exit false; $1; bye" "ftp://$H:21" 2>&1 | sed -e "s/$FTP_PASSWORD/***/g" -e 's/ftp:\/\/[^@]*@/ftp:\/\/***@/g'; }
A=$(F "put -O / /tmp/$M; cls -1 -F -a /; echo ===; cls -1 -F -a /_hetec/; echo ===; cls -1 -F -a /_hetec/config/")
H1=$(curl -s -o /dev/null -w '%{http_code}' "https://ps.hetec-gmbh.de/$M"); H2=$(curl -s -o /dev/null -w '%{http_code}' "https://hetec-gmbh.de/$M"); H3=$(curl -s -o /dev/null -w '%{http_code}' "https://www.hetec-gmbh.de/$M")
H4=$(curl -s "https://ps.hetec-gmbh.de/" | head -c 300 | tr -d '\n')
B=$(F "rm -f /$M; rm -f /_hetec/config/config-o2-test.php; cls -1 -a /_hetec/config/")
python3 - "$A" "$H1 $H2 $H3" "$H4" "$B" <<'PY' > ergebnis.json
import json, sys
print(json.dumps({"liste": sys.argv[1], "marker_http_ps_haupt_www": sys.argv[2], "startseite_ps": sys.argv[3], "aufraeumen": sys.argv[4]}, ensure_ascii=False))
PY
echo fertig

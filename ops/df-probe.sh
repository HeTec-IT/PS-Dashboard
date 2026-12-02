#!/bin/bash
# Aufräumen (altes Testpasswort-Hash entfernen) + Erreichbarkeit der verlinkten Anwendungen + TLS-Zertifikat ps.hetec-gmbh.de
set -u
H="sxb1plzcpnl508182.prod.sxb1.secureserver.net"
A=$(lftp -u "$FTP_USERNAME","$FTP_PASSWORD" -e "set ftp:ssl-force true; set ftp:ssl-protect-data true; set ftp:ssl-protect-list true; set ssl:verify-certificate true; set ssl:check-hostname true; set ftp:passive-mode true; set net:max-retries 1; set net:timeout 25; set cmd:fail-exit false; rm -f /_hetec/config/.htpasswd-o2-test; rm -f /_hetec/config/config-o2-test.php; cls -1 -a /_hetec/config/; bye" "ftp://$H:21" 2>&1 | sed -e 's/ftp:\/\/[^@]*@/ftp:\/\/***@/g' | tr '\n' ' ')
L=""; for u in https://hetec-it.github.io/Aktionsmappen-Dashboard/ https://hetec-it.github.io/Freunde-werben-Freunde/ https://hetec-it.github.io/Pencil-Selling-Administration/ https://hetec-it.github.io/PS-Dashboard/; do L="$L $u=$(curl -s -o /dev/null -L -w '%{http_code}' "$u")"; done
C=$(echo | timeout 15 openssl s_client -connect ps.hetec-gmbh.de:443 -servername ps.hetec-gmbh.de 2>/dev/null | openssl x509 -noout -subject -issuer -enddate -ext subjectAltName 2>/dev/null | tr '\n' ' ')
python3 - "$A" "$L" "$C" <<'PY' > ergebnis.json
import json, sys
print(json.dumps({"aufraeumen": sys.argv[1], "links": sys.argv[2], "https_zertifikat": sys.argv[3]}, ensure_ascii=False))
PY
echo fertig

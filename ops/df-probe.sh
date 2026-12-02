#!/bin/bash
# Webverzeichnis suchen: Verzeichnisbaum (2 Ebenen) lesen, Marker in jedes Verzeichnis, HTTPS-Abruf, alle Marker löschen.
# (Lauf 2)
set -u
H="sxb1plzcpnl508182.prod.sxb1.secureserver.net"
F() { lftp -u "$FTP_USERNAME","$FTP_PASSWORD" -e "set ftp:ssl-force true; set ftp:ssl-protect-data true; set ftp:ssl-protect-list true; set ssl:verify-certificate true; set ssl:check-hostname true; set ftp:passive-mode true; set net:max-retries 1; set net:timeout 25; set cmd:fail-exit false; $1; bye" "ftp://$H:21" 2>&1 | sed -e "s/$FTP_PASSWORD/***/g" -e 's/ftp:\/\/[^@]*@/ftp:\/\/***@/g'; }
T=$(F "find -d 3 /" | grep -v '^/_hetec/\(src\|bin\|sql\)/' | head -120)
DIRS=$(echo "$T" | grep '/$' | grep -v '^/_hetec' | head -25)
M="hetec-marker-$(openssl rand -hex 8).txt"; echo hetec > "/tmp/$M"
F "$(for d in $DIRS; do printf 'put -O %s /tmp/%s; ' "$d" "$M"; done)" > /dev/null
HIT=""; for d in $DIRS; do :; done
C1=$(curl -s -o /dev/null -w '%{http_code}' "https://ps.hetec-gmbh.de/$M")
C2=$(curl -s -o /dev/null -w '%{http_code}' "https://ps.hetec-gmbh.de/o2-test/$M")
C3=$(curl -s -o /dev/null -w '%{http_code}' "https://ps.hetec-gmbh.de/public/$M")
if [ "$C1" = 200 ]; then for d in $DIRS; do F "rm -f $d$M" > /dev/null; [ "$(curl -s -o /dev/null -w '%{http_code}' "https://ps.hetec-gmbh.de/$M")" != 200 ] && { HIT="$d"; break; }; done; fi
F "$(for d in $DIRS; do printf 'rm -f %s%s; ' "$d" "$M"; done)" > /dev/null
R1=$(curl -s -D - -o /tmp/root.html "https://ps.hetec-gmbh.de/" | head -12 | tr -d '\r'); B1=$(head -c 400 /tmp/root.html | tr -d '\n')
R2=$(curl -s -o /dev/null -w '%{http_code}' "https://ps.hetec-gmbh.de/o2-test/")
python3 - "$T" "$C1 $C2 $C3" "$HIT" "$R1" "$B1" "$R2" <<'PY' > ergebnis.json
import json, sys
a = sys.argv
print(json.dumps({"baum": a[1], "marker_root_o2test_public": a[2], "treffer_verzeichnis": a[3], "root_header": a[4], "root_body": a[5], "o2test_status": a[6]}, ensure_ascii=False))
PY
echo fertig

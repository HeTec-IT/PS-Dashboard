#!/bin/bash
# Neuer FTP-Server aus Secret: Name, IP, Zertifikat, FTPS-Anmeldung mit voller Prüfung, Verzeichnisbaum (2 Ebenen)
set -u
S=$(printf %s "$FTP_SERVER" | sed -E 's#^(ftps?|sftp)://##; s#/.*##'); HOSTN=${S%%:*}; PORT=${S##*:}; [ "$PORT" = "$S" ] && PORT=21
IP=$(getent ahostsv4 "$HOSTN" | awk 'NR==1{print $1}')
CERT=$(echo | timeout 20 openssl s_client -starttls ftp -connect "$HOSTN:$PORT" -servername "$HOSTN" 2>&1 | grep -E 'subject=|issuer=|Verify return code' | head -4)
SAN=$(echo | timeout 20 openssl s_client -starttls ftp -connect "$HOSTN:$PORT" -servername "$HOSTN" 2>/dev/null | openssl x509 -noout -ext subjectAltName 2>/dev/null | tail -1)
L=$(lftp -u "$FTP_USERNAME","$FTP_PASSWORD" -e "set ftp:ssl-force true; set ftp:ssl-protect-data true; set ftp:ssl-protect-list true; set ssl:verify-certificate true; set ssl:check-hostname true; set ftp:passive-mode true; set net:max-retries 1; set net:timeout 25; set cmd:fail-exit false; find -d 2 /; bye" "ftp://$HOSTN:$PORT" 2>&1 | sed -e "s/$FTP_PASSWORD/***/g" -e 's/ftp:\/\/[^@]*@/ftp:\/\/***@/g' | grep -v '^/_hetec/\(src\|bin\|sql\)/' | head -80)
python3 - "$HOSTN" "$PORT" "$IP" "$CERT" "$SAN" "$L" <<'PY' > ergebnis.json
import json, sys
k = ["host", "port", "ip", "zertifikat", "san", "ftps_baum"]
print(json.dumps(dict(zip(k, sys.argv[1:])), ensure_ascii=False))
PY
echo fertig

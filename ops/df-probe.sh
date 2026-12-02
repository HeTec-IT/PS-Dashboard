#!/bin/bash
# Prüft nur, ob die FTP-Secrets seit 14:00 geändert wurden (Vergleich von Prüfsummen, keine Ausgabe der Werte)
set -u
U=$(printf %s "$FTP_USERNAME" | sha256sum | cut -c1-64)
S=$(printf %s "$FTP_SERVER" | sed -E 's#^(ftps?|sftp)://##; s#/.*##')
python3 - "$U" "501fcf1d73f94201ded8de14f4d9877f951812be279c266d114c554eb00ac2f0" "$S" <<'PY' > ergebnis.json
import json, sys, re
u, known, s = sys.argv[1:4]
form = "IP 92.205.174.201" if s == "92.205.174.201" else ("IP" if re.match(r"^\d+(\.\d+){3}$", s) else ("Hostname " + s if s.endswith("secureserver.net") or s.endswith("hetec-gmbh.de") else "anderer Hostname"))
print(json.dumps({"ftp_benutzer_unveraendert": u == known, "ftp_server_form": form}, ensure_ascii=False))
PY
echo fertig

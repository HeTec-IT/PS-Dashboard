#!/bin/bash
# HeTec Sales – isolierte Testumgebung /wobis-test/ bereitstellen oder entfernen. Auftrag Diego 14.12.2026.
# Legt AUSSCHLIESSLICH die zwei neuen Ordner /wobis-test/ (Web) und /_hetec-wobis/ (Programm, von außen gesperrt) an.
# Keine bestehende Datei wird verändert, keine Datenbank, keine Konfiguration. Vorher: Rücksicherung der produktiven
# Programmdateien (verschlüsselt) und Abdruck der Produktivumgebung; nachher: Abdruck muss identisch sein, sonst wird
# die Testumgebung wieder entfernt. Zugangsdaten nur aus der Umgebung; nichts davon in Ausgabe oder Statusdatei.
set -u
PHASE="${1:-}"
WT="${WT_DIR:-ops/wobistest}"; SCHL="${WT_SCHLUESSEL:-ops/wobis}"; AP="${WT_ARBEIT:-/tmp/wt}"
HOST="${WT_FTP_HOST:-sxb1plzcpnl508182.prod.sxb1.secureserver.net}"; PORT="${WT_FTP_PORT:-21}"
SITE="${WT_SITE:-https://ps.hetec-gmbh.de}"; APP="${WT_APP:-o2}"; TAPP="${WT_TESTAPP:-sales-test}"
STATUS="$WT/status.json"; LAUF="${GITHUB_RUN_ID:-lokal}"; KENNUNG="HeTec Sales Testumgebung wobis-test"
PAKET="${WT_PAKET:-paket}"   # paket = aktueller Stand; paket-vor-umbau = Stand vor dem Umbau (Rückweg)
umask 077; mkdir -p "$AP"
NETRC="$AP/netrc"; printf 'machine %s login %s password %s\n' "$HOST" "${FTP_USERNAME:-}" "${FTP_PASSWORD:-}" > "$NETRC"
FTP=(curl -sS --ssl-reqd --ftp-pasv --netrc-file "$NETRC" --connect-timeout 25 --max-time 180)
WEB=(curl -sS --max-time 40)
if [ -n "${WT_CACERT:-}" ]; then FTP+=(--cacert "$WT_CACERT"); fi
if [ -n "${WT_WEB_EXTRA:-}" ]; then read -r -a ZUS <<< "$WT_WEB_EXTRA"; WEB+=("${ZUS[@]}"); fi
BASIS="ftp://$HOST:$PORT"

merke() { printf '{"schritt":"%s","ergebnis":"%s"}\n' "$1" "$2" >> "$AP/schritte"; echo "$1: $2"; }
sauber() { local t; t="$(cat)"; [ -n "${FTP_PASSWORD:-}" ] && t="${t//"$FTP_PASSWORD"/***}"; [ -n "${FTP_USERNAME:-}" ] && t="${t//"$FTP_USERNAME"/<benutzer>}"; printf '%s' "$t" | tr -d '"\\' | tr '\n\r' '  ' | cut -c1-160; }
ende() {
  mkdir -p "$WT"
  { printf '{"lauf":"%s","phase":"%s","zeit":"%s","gesamt":"%s","schritte":[' "$LAUF" "$PHASE" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1"; paste -sd, "$AP/schritte" 2>/dev/null; printf ']}\n'; } > "$STATUS"
  rm -rf "$AP/paket" "$AP/prod" "$NETRC"
  echo "GESAMT: $1"; [ "$1" = "ok" ] && exit 0 || exit 1
}
dateien() { grep -v '^#' "$AP/paket/reihenfolge.txt" | grep -v '^$'; }             # Serverpfade der Testumgebung, in Hochlade-Reihenfolge
liste() { grep -v '^#' "$AP/paket/$1" | grep -v '^$'; }
hole() { "${FTP[@]}" "$BASIS/$1" -o "$2" 2>"$AP/fehler"; }
namen() { "${FTP[@]}" --list-only "$BASIS/$1" 2>"$AP/fehler" | tr -d '\r' | grep -v '^\.\.\?$' | sort; }
web() { "${WEB[@]}" -o "$AP/antwort" -w '%{http_code}' "$SITE$1" 2>/dev/null; }   # Statuscode; Inhalt in $AP/antwort
gesund() {
  local h c
  h="$("${WEB[@]}" -o "$AP/g.tmp" -w '%{http_code}' "$SITE/api/health?p=$RANDOM" 2>/dev/null)"
  c="$("${WEB[@]}" -o "$AP/g2.tmp" -w '%{http_code}' "$SITE/api/platform/$APP/netz?p=$RANDOM" 2>/dev/null)"
  BEFUND="Statusabfrage $h, Netz-Schnittstelle ohne Anmeldung $c (erwartet 200 und 401); Antwort $(wc -c < "$AP/g2.tmp" 2>/dev/null | tr -d ' ') Bytes, Felder: $(python3 -c 'import json,sys
try:
    j=json.load(open(sys.argv[1])); print(",".join(sorted(j.keys())[:14]) if isinstance(j,dict) else type(j).__name__)
except Exception: print("kein JSON")' "$AP/g2.tmp" 2>/dev/null | tr -d '"\\' | cut -c1-150)"   # nur Statuscodes und Feldnamen, keine Inhalte
  [ "$h" = "200" ] && [ "$(tr -d ' \n' < "$AP/g.tmp" 2>/dev/null)" = '{"ok":true}' ] && [ "$c" = "401" ]
}
lade_hoch() { # $1 lokale Datei, $2 Serverpfad – erst unter Zwischennamen, dann umbenennen
  local tmpn="$2.wt-$LAUF"
  "${FTP[@]}" --ftp-create-dirs -T "$1" "$BASIS/$tmpn" >/dev/null 2>"$AP/fehler" || return 1
  if "${FTP[@]}" -Q "RNFR $tmpn" -Q "RNTO $2" "$BASIS/" -o /dev/null 2>"$AP/fehler"; then return 0; fi
  "${FTP[@]}" -T "$1" "$BASIS/$2" >/dev/null 2>"$AP/fehler" || return 1
  "${FTP[@]}" -Q "-DELE $tmpn" "$BASIS/" -o /dev/null 2>/dev/null; return 0
}
# Abdruck der Produktivumgebung: Programmdateien (Prüfsumme), Ordnerinhalte (Namen, Größen, Zeitstempel) und ausgelieferte Seiten.
abdruck() { # $1 Zieldatei
  : > "$1"; local p v u c
  while read -r p; do if hole "$p" "$AP/a.tmp"; then echo "datei $p $(sha256sum < "$AP/a.tmp" | cut -d' ' -f1)" >> "$1"; else echo "datei $p fehlt" >> "$1"; fi; done < <(liste prod-dateien.txt)
  while read -r v; do [ "$v" = "." ] && v=""; echo "ordner /$v $("${FTP[@]}" "$BASIS/${v:+$v/}" 2>/dev/null | tr -d '\r' | grep -v '^d' | grep -v 'error_log\|\.wt-' | sort | sha256sum | cut -d' ' -f1)" >> "$1"; done < <(liste prod-ordner.txt)   # nur Dateien: Name, Größe, Zeitstempel
  echo "wurzel $(namen "" | grep -vx 'wobis-test\|_hetec-wobis\|error_log' | sha256sum | cut -d' ' -f1)" >> "$1"
  while read -r u; do c="$(web "$u")"; echo "web $u $c $(sha256sum < "$AP/antwort" | cut -d' ' -f1)" >> "$1"; done < <(liste prod-web.txt)
  rm -f "$AP/a.tmp"
}
vorhanden() { namen "" > "$AP/wurzel"; grep -qx 'wobis-test' "$AP/wurzel" || grep -qx '_hetec-wobis' "$AP/wurzel"; }
eigene() { hole "_hetec-wobis/kennung.txt" "$AP/k.tmp" && [ "$(head -n 1 "$AP/k.tmp" | tr -d '\r')" = "$KENNUNG" ]; }
entferne() { # löscht ausschließlich Dateien, die in einer Dateiliste DIESER Testumgebung stehen (Server-Liste und Paket-Liste), dann die leeren Ordner
  local f d
  { hole "_hetec-wobis/dateien.txt" "$AP/alt.txt" && tr -d '\r' < "$AP/alt.txt"; dateien; echo "_hetec-wobis/kennung.txt"; echo "_hetec-wobis/dateien.txt"; } 2>/dev/null \
    | grep -E '^(wobis-test|_hetec-wobis)/[A-Za-z0-9._/-]+$' | grep -v '\.\./' | sort -u > "$AP/weg.txt"
  # Reihenfolge: zuerst der API-Einstieg (Umgebung sofort außer Betrieb), Sperrdateien zuletzt
  { grep -x 'wobis-test/api/index.php' "$AP/weg.txt"; grep -vx 'wobis-test/api/index.php' "$AP/weg.txt" | grep -v '/\.htaccess$'; grep '/\.htaccess$' "$AP/weg.txt"; } > "$AP/weg2.txt"
  while read -r f; do "${FTP[@]}" -Q "-DELE $f" -Q "-DELE $f.wt-$LAUF" "$BASIS/" -o /dev/null 2>/dev/null; done < "$AP/weg2.txt"
  sed 's|/[^/]*$||' "$AP/weg.txt" | awk -F/ '{p=$1; print p; for(i=2;i<=NF;i++){p=p"/"$i; print p}}' | sort -u | awk '{print length($0)" "$0}' | sort -rn | cut -d' ' -f2- > "$AP/ordner.txt"
  while read -r d; do "${FTP[@]}" -Q "-RMD $d" "$BASIS/" -o /dev/null 2>/dev/null; done < "$AP/ordner.txt"
  ! vorhanden
}

case "$PHASE" in
entschluesseln)
  : > "$AP/schritte"
  export KDF="${FTP_PASSWORD:-}|${DB_PASSWORD:-}|hetec-paket-v1"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -pass env:KDF -in "$SCHL/runner-priv.enc" -out "$AP/priv.pem" 2>/dev/null || { merke "schluessel" "nicht lesbar"; ende "fehler"; }
  openssl pkeyutl -decrypt -inkey "$AP/priv.pem" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -in "$WT/$PAKET.key.enc" -out "$AP/k.bin" 2>/dev/null \
    && openssl enc -d -aes-256-cbc -pbkdf2 -iter 10000 -md sha256 -pass "file:$AP/k.bin" -in "$WT/$PAKET.enc" -out "$AP/paket.tgz" 2>/dev/null \
    && tar -xzf "$AP/paket.tgz" -C "$AP" || { rm -f "$AP/priv.pem" "$AP/k.bin"; merke "paket" "nicht lesbar"; ende "fehler"; }
  shred -u "$AP/priv.pem" "$AP/k.bin" "$AP/paket.tgz" 2>/dev/null; rm -f "$AP/priv.pem" "$AP/k.bin" "$AP/paket.tgz"
  # Sicherheitsnetz: das Paket darf ausschließlich Pfade der zwei neuen Ordner enthalten
  if dateien | grep -qvE '^(wobis-test|_hetec-wobis)/[A-Za-z0-9._/-]+$' || dateien | grep -q '\.\./'; then merke "paket" "enthält Pfade außerhalb der Testumgebung – abgebrochen"; ende "fehler"; fi
  while read -r f; do [ -f "$AP/paket/dateien/$f" ] || { merke "paket" "unvollständig"; ende "fehler"; }; done < <(dateien)
  merke "paket" "entschlüsselt, $(dateien | wc -l | tr -d ' ') Dateien, nur /wobis-test/ und /_hetec-wobis/"
  ;;
sichern)
  [ -n "${FTP_USERNAME:-}" ] && [ -n "${FTP_PASSWORD:-}" ] || { merke "zugang" "fehlt"; ende "fehler"; }
  gesund || { sleep 15; gesund; } || { sleep 30; gesund; } || { merke "vorher" "Produktivumgebung antwortet vor der Bereitstellung nicht wie erwartet ($BEFUND) – nichts verändert"; ende "fehler"; }
  merke "vorher" "Produktivumgebung gesund"
  namen "" > "$AP/wurzel" || { merke "verbindung" "fehlgeschlagen: $(sauber < "$AP/fehler")"; ende "fehler"; }
  [ -s "$AP/wurzel" ] || { merke "verbindung" "Webverzeichnis nicht lesbar – nichts verändert"; ende "fehler"; }
  if vorhanden; then if eigene; then merke "ziel" "Testumgebung besteht bereits (eigene Kennung) – wird aktualisiert"; else merke "ziel" "Ordner /wobis-test/ oder /_hetec-wobis/ besteht bereits und stammt nicht von dieser Bereitstellung – nichts verändert"; ende "fehler"; fi
  else merke "ziel" "Ordner /wobis-test/ und /_hetec-wobis/ bestehen noch nicht"; fi
  namen "_hetec-sales/config/" > "$AP/konf"   # nur Dateinamen – Inhalte werden nie gelesen
  grep -qx 'config-sales-test.php' "$AP/konf" && grep -qx 'config-o2.php' "$AP/konf" || { merke "voraussetzung" "bestehende Test- oder Produktivkonfiguration nicht gefunden – nichts verändert"; ende "fehler"; }
  merke "voraussetzung" "bestehende Testkonfiguration (Test-Mandanten) vorhanden; Inhalt nicht gelesen"
  while read -r f; do
    case "$f" in
      *.php) php -l "$AP/paket/dateien/$f" >/dev/null 2>&1 || { merke "syntax" "PHP-Fehler in einer Datei – nichts verändert"; ende "fehler"; } ;;
      *.js) cp "$AP/paket/dateien/$f" "$AP/pruef.js"; node --check "$AP/pruef.js" >/dev/null 2>&1 || { merke "syntax" "JavaScript-Fehler in einer Datei – nichts verändert"; ende "fehler"; } ;;
    esac
  done < <(dateien)
  merke "syntax" "alle Dateien fehlerfrei"
  # Rücksicherung: produktive Programmdateien (ohne Konfiguration, ohne Daten) – verschlüsselt, nur mit den Zugangsdaten des Workflows lesbar
  mkdir -p "$AP/prod"; N=0
  while read -r p; do mkdir -p "$(dirname "$AP/prod/$p")"; hole "$p" "$AP/prod/$p" && N=$((N+1)) || rm -f "$AP/prod/$p"; done < <(liste prod-dateien.txt)
  [ "$N" -ge 8 ] || { merke "sicherung" "produktive Programmdateien nicht lesbar – nichts verändert"; ende "fehler"; }
  tar -czf "$AP/prod.tgz" -C "$AP/prod" . && openssl rand -hex 32 > "$AP/sk" \
    && openssl enc -aes-256-cbc -pbkdf2 -iter 10000 -md sha256 -pass "file:$AP/sk" -in "$AP/prod.tgz" -out "$WT/sicherung-$LAUF.enc" \
    && openssl pkeyutl -encrypt -pubin -inkey "$SCHL/runner-pub.pem" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -in "$AP/sk" -out "$WT/sicherung-$LAUF.key.enc" \
    || { merke "sicherung" "fehlgeschlagen – nichts verändert"; ende "fehler"; }
  rm -f "$AP/sk" "$AP/prod.tgz"; rm -rf "$AP/prod"
  merke "sicherung" "$N produktive Programmdateien verschlüsselt gesichert"
  # Abdruck vorher, zweimal: nur Seiten, die von sich aus gleich bleiben, werden später verglichen
  abdruck "$AP/vor1"; sleep 2; abdruck "$AP/vor2"
  grep -Fxf "$AP/vor1" "$AP/vor2" > "$AP/vorher"
  merke "abdruck" "Produktivumgebung erfasst ($(wc -l < "$AP/vorher" | tr -d ' ') Merkmale: Programmdateien, Ordnerinhalte, ausgelieferte Seiten)"
  ;;
bereitstellen)
  [ -s "$AP/vorher" ] || { merke "ablauf" "Abdruck fehlt"; ende "fehler"; }
  ABBAU() { if entferne; then merke "ruecknahme" "Testumgebung wieder vollständig entfernt"; else merke "ruecknahme" "Testumgebung konnte nicht vollständig entfernt werden – bitte prüfen"; fi; }
  # Dateien der Vorversion, die es nicht mehr gibt, entfernen (nur eigene)
  if hole "_hetec-wobis/dateien.txt" "$AP/alt.txt"; then tr -d '\r' < "$AP/alt.txt" | grep -E '^(wobis-test|_hetec-wobis)/[A-Za-z0-9._/-]+$' | grep -v '\.\./' | grep -vxFf <(dateien) | while read -r f; do "${FTP[@]}" -Q "-DELE $f" "$BASIS/" -o /dev/null 2>/dev/null; done; fi
  printf '%s\n' "$KENNUNG" > "$AP/kennung.txt"; dateien > "$AP/dateien.txt"
  lade_hoch "$AP/paket/dateien/_hetec-wobis/.htaccess" "_hetec-wobis/.htaccess" && lade_hoch "$AP/kennung.txt" "_hetec-wobis/kennung.txt" && lade_hoch "$AP/dateien.txt" "_hetec-wobis/dateien.txt" \
    || { merke "hochladen" "fehlgeschlagen: $(sauber < "$AP/fehler")"; ABBAU; ende "fehler"; }
  while read -r f; do
    lade_hoch "$AP/paket/dateien/$f" "$f" || { merke "hochladen" "fehlgeschlagen: $(sauber < "$AP/fehler")"; ABBAU; ende "fehler"; }
  done < <(dateien)
  merke "hochladen" "$(dateien | wc -l | tr -d ' ') Dateien in /wobis-test/ und /_hetec-wobis/ abgelegt"
  sleep "${WT_WARTEN:-4}"; OK=1
  while read -r f; do hole "$f" "$AP/nach" && [ "$(sha256sum < "$AP/nach" | cut -d' ' -f1)" = "$(sha256sum < "$AP/paket/dateien/$f" | cut -d' ' -f1)" ] || { OK=0; merke "nachpruefung" "eine Datei auf dem Server stimmt nicht"; break; }; done < <(dateien)
  pr() { if [ "$2" = "1" ]; then merke "test-$1" "ok"; else OK=0; merke "test-$1" "NICHT erfüllt"; fi; }   # $1 Name, $2 1/0
  T="/wobis-test"
  c="$(web "$T/api/health?p=$RANDOM")"; [ "$c" = "200" ] && [ "$(tr -d ' \n' < "$AP/antwort")" = '{"ok":true}' ] && pr "start" 1 || pr "start" 0
  c="$(web "$T/api/auth/session?p=$RANDOM")"; [ "$c" = "200" ] && grep -q '"signedIn":false' "$AP/antwort" && pr "ohne-anmeldung-kein-zugang" 1 || pr "ohne-anmeldung-kein-zugang" 0
  X=1; for u in "/api/platform/$TAPP/netz" "/api/platform/$TAPP/me" "/api/auth/test-login" "/api/auth/callback" "/api/auth/notfall" "/api/ops/status" "/api/ps/$TAPP/statistik"; do [ "$(web "$T$u")" = "401" ] || X=0; done; pr "schnittstellen-nur-mit-testsitzung" $X
  r="$("${WEB[@]}" -o /dev/null -w '%{http_code} %{redirect_url}' "$SITE$T/api/auth/login" 2>/dev/null)"
  case "$r" in "302 "*"/api/auth/login?return=%2Fwobis-test%2Fapi%2Fauth%2Flogin"*) pr "anmeldung-nur-ueber-bestehende-microsoft-anmeldung" 1 ;; *) pr "anmeldung-nur-ueber-bestehende-microsoft-anmeldung" 0 ;; esac
  X=1; for u in "/_hetec-wobis/config/config.php" "/_hetec-wobis/src/Api.php" "/_hetec-wobis/kennung.txt" "$T/_hetec-wobis/src/Api.php" "$T/admin/" "$T/_hetec-sales/config/config-o2.php"; do c="$(web "$u")"; [ "$c" = "403" ] || [ "$c" = "404" ] || X=0; done; pr "programm-und-konfiguration-von-aussen-gesperrt" $X
  c="$(web "$T/")"; [ "$c" = "200" ] && grep -qi '<html' "$AP/antwort" && pr "oberflaeche" 1 || pr "oberflaeche" 0
  if [ -f "$AP/paket/dateien/wobis-test/index.html" ]; then [ "$(sha256sum < "$AP/antwort" | cut -d' ' -f1)" = "$(sha256sum < "$AP/paket/dateien/wobis-test/index.html" | cut -d' ' -f1)" ] && pr "eigene-startdatei-der-testumgebung" 1 || pr "eigene-startdatei-der-testumgebung" 0; fi
  if [ -s "$AP/paket/basis.txt" ]; then G=1; while read -r u h; do web "$u" >/dev/null; [ "$(sha256sum < "$AP/antwort" | cut -d' ' -f1)" = "$h" ] || G=0; done < "$AP/paket/basis.txt"
    if [ "$G" = "1" ]; then merke "grundlage" "eigene Startdateien beruhen auf dem aktuellen Produktivstand"; else merke "grundlage" "Hinweis: Produktiv-Startdatei wurde seit der Vorlage geändert – Testumgebung beruht auf dem Stand der Vorlage"; fi; fi
  c="$(web "$T/hetec-config.js?p=$RANDOM")"; [ "$c" = "200" ] && grep -q '"api":"/wobis-test/api"' "$AP/antwort" && grep -q "\"defaultApp\":\"$TAPP\"" "$AP/antwort" && pr "eigene-schnittstelle-und-test-mandant" 1 || pr "eigene-schnittstelle-und-test-mandant" 0
  c="$(web "$T/hetec-sales/shell.js?p=$RANDOM")"; [ "$c" = "200" ] && grep -q 'Geschützter Bereich' "$AP/antwort" && pr "sperrmeldung" 1 || pr "sperrmeldung" 0
  # Produktivumgebung: gesund und unverändert (sofort und nach Ablauf eines möglichen Programm-Zwischenspeichers)
  gesund || { sleep 6; gesund; } || { OK=0; merke "produktiv" "antwortet nach der Bereitstellung nicht wie erwartet"; }
  abdruck "$AP/nachher"
  if [ -z "$(grep -vxFf "$AP/nachher" "$AP/vorher")" ]; then merke "produktiv-unveraendert" "alle $(wc -l < "$AP/vorher" | tr -d ' ') Merkmale identisch (Programmdateien, Ordnerinhalte, Konfigurationsordner, ausgelieferte Seiten)"
  else OK=0; merke "produktiv-unveraendert" "ABWEICHUNG bei: $(grep -vxFf "$AP/nachher" "$AP/vorher" | cut -d' ' -f1-2 | tr '\n' ';' | cut -c1-200)"; fi
  if [ "$OK" = "1" ]; then sleep "${WT_WARTEN2:-65}"; gesund || { sleep 6; gesund; } || { OK=0; merke "produktiv-2" "antwortet nach der Wartezeit nicht wie erwartet"; }
    c="$(web "$T/api/health?p=$RANDOM")"; [ "$c" = "200" ] || { OK=0; merke "test-start-2" "Testumgebung antwortet nach der Wartezeit nicht"; }; fi
  if [ "$OK" = "0" ]; then ABBAU; sleep 3; if gesund; then merke "produktiv-nach-ruecknahme" "gesund"; else merke "produktiv-nach-ruecknahme" "antwortet NICHT wie erwartet – bitte sofort prüfen"; fi; ende "fehler"; fi
  merke "produktiv" "zweimal gesund (sofort und nach Wartezeit)"
  ende "ok"
  ;;
entfernen)
  [ -n "${FTP_USERNAME:-}" ] && [ -n "${FTP_PASSWORD:-}" ] || { merke "zugang" "fehlt"; ende "fehler"; }
  if ! vorhanden; then merke "entfernen" "Testumgebung ist nicht vorhanden – nichts zu tun"; ende "ok"; fi
  eigene || { merke "entfernen" "Ordner stammt nicht von dieser Bereitstellung – nichts verändert"; ende "fehler"; }
  abdruck "$AP/vor1"; sleep 2; abdruck "$AP/vor2"; grep -Fxf "$AP/vor1" "$AP/vor2" > "$AP/vorher"
  if entferne; then merke "entfernen" "/wobis-test/ und /_hetec-wobis/ vollständig entfernt"; else merke "entfernen" "nicht vollständig – bitte prüfen"; ende "fehler"; fi
  sleep "${WT_WARTEN:-4}"; c="$(web "/wobis-test/api/health?p=$RANDOM")"; [ "$c" != "200" ] || { merke "nachpruefung" "Testumgebung antwortet noch"; ende "fehler"; }
  abdruck "$AP/nachher"
  if gesund && [ -z "$(grep -vxFf "$AP/nachher" "$AP/vorher")" ]; then merke "produktiv-unveraendert" "gesund, alle Merkmale identisch"; else merke "produktiv-unveraendert" "ABWEICHUNG – bitte prüfen"; ende "fehler"; fi
  ende "ok"
  ;;
diagnose)   # nur lesend, ohne Anmeldung, ohne FTP: Statuscode, Inhaltstyp, Länge und Feldnamen (keine Werte) öffentlicher Antworten
  : > "$AP/schritte"
  for u in "/api/health" "/api/auth/session" "/api/platform/$APP/netz" "/api/platform/$APP/me" "/wobis-test/api/health" "/wobis-test/api/auth/session" "/wobis-test/api/platform/$TAPP/netz" "/_hetec-wobis/config/config.php" "/hetec-config.js" "/wobis-test/hetec-config.js"; do
    r="$("${WEB[@]}" -o "$AP/antwort" -w '%{http_code} %{content_type} %{size_download}' "$SITE$u?p=$RANDOM" 2>/dev/null | tr -d '"\\')"
    k="$(python3 -c 'import json,sys
try:
    j=json.load(open(sys.argv[1])); print(",".join(sorted(j.keys())[:14]) if isinstance(j,dict) else type(j).__name__)
except Exception: print("kein JSON")' "$AP/antwort" 2>/dev/null | tr -d '"\\' | cut -c1-150)"
    t="$(grep -o -i -m1 '<title>[^<]*' "$AP/antwort" 2>/dev/null | head -n 1 | sed 's/<[^>]*>//' | tr -d '"\\' | cut -c1-60)"
    merke "abruf $u" "$r | Felder: $k${t:+ | Seitentitel: $t}"
  done
  for u in "/index.html" "/fachhandel/index.html" "/wobis-test/index.html" "/wobis-test/fachhandel/index.html"; do
    c="$(web "$u")"; merke "startdatei $u" "$c | $(wc -c < "$AP/antwort" | tr -d ' ') Bytes | ohne Zeilenende-Zeichen: $(tr -d '\r' < "$AP/antwort" | sha256sum | cut -c1-16)"
  done
  ende "ok"
  ;;
*) echo "Aufruf: umgebung.sh entschluesseln | sichern | bereitstellen | entfernen | diagnose"; exit 2 ;;
esac

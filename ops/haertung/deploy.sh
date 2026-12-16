#!/bin/bash
# HeTec Sales – Sicherheitsprüfung 16.12.2026, Teil 2: Admin-Dashboard ohne feste Adresse, Firebase-Schlüssel geleert, Verbindungstest. Auftrag Diego 16.12.2026.
# Austauschweg von ops/links-entfernen (15.12.2026) mit zwei Ergänzungen: Art „conf“ (.htaccess – kein Abruf über die Website, da der
# Webserver solche Dateien nie ausliefert) und erwartete Antworten nach dem Austausch (paket/erwartung.txt: Pfad|Status|Kurzname).
# Tauscht ausschließlich die im verschlüsselten Paket genannten Dateien aus. Keine Datenbank, keine Konfiguration mit Zugangsdaten.
# Ablauf: entschluesseln → pruefen (Serverstand = erwarteter Stand? Syntax? Sicherung) → hochladen (Reihenfolge, Umbenennen,
# Nachprüfung, bei Fehler automatisch zurück). Zugangsdaten nur aus der Umgebung; nichts davon in Ausgabe oder Statusdatei.
set -u
PHASE="${1:-}"
WB="${WB_DIR:-ops/haertung}"; AP="${WB_ARBEIT:-/tmp/wb}"
HOST="${WB_FTP_HOST:-sxb1plzcpnl508182.prod.sxb1.secureserver.net}"; PORT="${WB_FTP_PORT:-21}"
SITE="${WB_SITE:-https://ps.hetec-gmbh.de}"; APP="${WB_APP:-o2}"; NETZ_CODE="${WB_NETZ_CODE:-401}"
STATUS="$WB/status.json"; LAUF="${GITHUB_RUN_ID:-lokal}"
umask 077; mkdir -p "$AP"
NETRC="$AP/netrc"; printf 'machine %s login %s password %s\n' "$HOST" "${FTP_USERNAME:-}" "${FTP_PASSWORD:-}" > "$NETRC"
FTP=(curl -sS --ssl-reqd --ftp-pasv --netrc-file "$NETRC" --connect-timeout 25 --max-time 180)
WEB=(curl -sS --max-time 40)
if [ -n "${WB_CACERT:-}" ]; then FTP+=(--cacert "$WB_CACERT"); fi
BASIS="ftp://$HOST:$PORT"

merke() { printf '{"schritt":"%s","ergebnis":"%s"}\n' "$1" "$2" >> "$AP/schritte"; echo "$1: $2"; }
sauber() { local t; t="$(cat)"; [ -n "${FTP_PASSWORD:-}" ] && t="${t//"$FTP_PASSWORD"/***}"; [ -n "${FTP_USERNAME:-}" ] && t="${t//"$FTP_USERNAME"/<benutzer>}"; printf '%s' "$t" | tr -d '"\\' | tr '\n\r' '  ' | cut -c1-160; }
ende() {
  mkdir -p "$WB"
  { printf '{"lauf":"%s","phase":"%s","zeit":"%s","gesamt":"%s","schritte":[' "$LAUF" "$PHASE" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1"; paste -sd, "$AP/schritte" 2>/dev/null; printf ']}\n'; } > "$STATUS"
  echo "GESAMT: $1"; [ "$1" = "ok" ] && exit 0 || exit 1
}
summe() { tr -d '\r' < "$1" | sha256sum | cut -d' ' -f1; }
ziele() { grep -v '^#' "$AP/paket/ziele.txt" | grep -v '^$'; }   # Zeilen: Serverpfad|Schlüssel|Art|Kurzname
hole() { "${FTP[@]}" "$BASIS/$1" -o "$2" 2>"$AP/fehler"; }
gesund() {
  local h c
  h="$("${WEB[@]}" ${WB_CACERT_WEB:+--cacert "$WB_CACERT_WEB"} "$SITE/api/health?p=$RANDOM" 2>/dev/null | tr -d ' \n')"
  c="$("${WEB[@]}" ${WB_CACERT_WEB:+--cacert "$WB_CACERT_WEB"} -o /dev/null -w '%{http_code}' "$SITE/api/platform/$APP/netz?p=$RANDOM" 2>/dev/null)"
  [ "$h" = '{"ok":true}' ] && [ "$c" = "$NETZ_CODE" ]
}
lade_hoch() { # $1 lokale Datei, $2 Serverpfad – erst unter Zwischennamen, dann umbenennen (kein halb geschriebener Stand)
  local tmpn="$2.wb-$LAUF"
  "${FTP[@]}" -T "$1" "$BASIS/$tmpn" >/dev/null 2>"$AP/fehler" || return 1
  if "${FTP[@]}" -Q "RNFR $tmpn" -Q "RNTO $2" "$BASIS/" -o /dev/null 2>"$AP/fehler"; then return 0; fi
  "${FTP[@]}" -T "$1" "$BASIS/$2" >/dev/null 2>"$AP/fehler" || return 1
  "${FTP[@]}" -Q "-DELE $tmpn" "$BASIS/" -o /dev/null 2>/dev/null; return 0
}
verschluessle() { # $1 Quelle, $2 Zielname (ohne Endung) – nur der Runner (mit den Secrets) kann das wieder öffnen
  openssl rand -hex 32 > "$AP/sk"
  openssl enc -aes-256-cbc -pbkdf2 -iter 10000 -md sha256 -pass "file:$AP/sk" -in "$1" -out "$2.enc"
  openssl pkeyutl -encrypt -pubin -inkey "$WB/runner-pub.pem" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -in "$AP/sk" -out "$2.key.enc"
  shred -u "$AP/sk" 2>/dev/null || rm -f "$AP/sk"
}
entschluessle() { # $1 Name (ohne Endung), $2 Zieldatei
  openssl pkeyutl -decrypt -inkey "$AP/priv.pem" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -in "$1.key.enc" -out "$AP/k.bin" 2>/dev/null || return 1
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 10000 -md sha256 -pass "file:$AP/k.bin" -in "$1.enc" -out "$2" 2>/dev/null || return 1
  shred -u "$AP/k.bin" 2>/dev/null || rm -f "$AP/k.bin"
}

case "$PHASE" in
entschluesseln)
  : > "$AP/schritte"
  export KDF="${FTP_PASSWORD:-}|${DB_PASSWORD:-}|hetec-paket-v1"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -pass env:KDF -in "$WB/runner-priv.enc" -out "$AP/priv.pem" 2>/dev/null || { merke "schluessel" "nicht lesbar"; ende "fehler"; }
  entschluessle "$WB/paket" "$AP/paket.tgz" && tar -xzf "$AP/paket.tgz" -C "$AP" || { merke "paket" "nicht lesbar"; ende "fehler"; }
  if [ "${2:-}" = "zurueck" ]; then
    S="$(cat "$WB/sicherung-aktuell.txt" 2>/dev/null)"; [ -n "$S" ] && [ -f "$WB/$S.enc" ] || { merke "sicherung" "keine Sicherung vorhanden"; ende "fehler"; }
    mkdir -p "$AP/alt"; entschluessle "$WB/$S" "$AP/alt.tgz" && tar -xzf "$AP/alt.tgz" -C "$AP/alt" || { merke "sicherung" "nicht lesbar"; ende "fehler"; }
  fi
  shred -u "$AP/priv.pem" "$AP/paket.tgz" 2>/dev/null; rm -f "$AP/alt.tgz"
  merke "paket" "entschlüsselt, $(ziele | wc -l | tr -d ' ') Zieldateien"
  ;;
pruefen)
  [ -n "${FTP_USERNAME:-}" ] && [ -n "${FTP_PASSWORD:-}" ] || { merke "zugang" "fehlt"; ende "fehler"; }
  gesund || { merke "vorher" "Anwendung antwortet vor der Änderung nicht wie erwartet – nichts verändert"; ende "fehler"; }
  merke "vorher" "Anwendung gesund"
  "${FTP[@]}" --list-only "$BASIS/" 2>"$AP/fehler" | tr -d '\r' | sort > "$AP/wurzel-vorher" || { merke "verbindung" "fehlgeschlagen: $(sauber < "$AP/fehler")"; ende "fehler"; }
  mkdir -p "$AP/ist" "$AP/final"; NEUES=0
  while IFS='|' read -r pfad key art kurz; do
    mkdir -p "$(dirname "$AP/ist/$pfad")" "$(dirname "$AP/final/$pfad")"
    hole "$pfad" "$AP/ist/$pfad" || { merke "bestand-$kurz" "Datei auf dem Server nicht lesbar – nichts verändert"; ende "fehler"; }
    IST="$(summe "$AP/ist/$pfad")"
    if [ "$IST" = "$(summe "$AP/paket/neu/$key")" ]; then cp "$AP/paket/neu/$key" "$AP/final/$pfad"; merke "bestand-$kurz" "bereits aktuell"
    elif [ "$IST" = "$(summe "$AP/paket/basis/$key")" ]; then cp "$AP/paket/neu/$key" "$AP/final/$pfad"; NEUES=1; merke "bestand-$kurz" "entspricht dem geprüften Ausgangsstand"
    elif [ "$art" != "php" ] && tr -d '\r' < "$AP/ist/$pfad" > "$AP/final/$pfad" && patch -s -F0 --no-backup-if-mismatch "$AP/final/$pfad" < "$AP/paket/patch/$key.diff" >/dev/null 2>&1; then NEUES=1; merke "bestand-$kurz" "weicht ab, Änderung passt ohne Unschärfe"
    elif [ "$art" != "php" ] && tr -d '\r' < "$AP/ist/$pfad" > "$AP/final/$pfad" && patch -s -R -F0 --dry-run "$AP/final/$pfad" < "$AP/paket/patch/$key.diff" >/dev/null 2>&1; then cp "$AP/ist/$pfad" "$AP/final/$pfad"; merke "bestand-$kurz" "bereits aktuell (abweichende Fassung)"
    else merke "bestand-$kurz" "weicht vom Ausgangsstand ab (Prüfsumme ${IST:0:12}, $(wc -c < "$AP/ist/$pfad" | tr -d ' ') Bytes) – nichts verändert"; ende "fehler"; fi
    case "$art" in
      php) php -l "$AP/final/$pfad" >/dev/null 2>&1 || { merke "syntax-$kurz" "PHP-Fehler – nichts verändert"; ende "fehler"; } ;;
      js) cp "$AP/final/$pfad" "$AP/pruef.js"; node --check "$AP/pruef.js" >/dev/null 2>&1 || { merke "syntax-$kurz" "JavaScript-Fehler – nichts verändert"; ende "fehler"; } ;;
    esac
  done < <(ziele)
  merke "syntax" "alle Dateien fehlerfrei"
  if [ "$NEUES" = "1" ]; then
    tar -czf "$AP/ist.tgz" -C "$AP/ist" . && verschluessle "$AP/ist.tgz" "$WB/sicherung-$LAUF" && echo "sicherung-$LAUF" > "$WB/sicherung-aktuell.txt" && rm -f "$AP/ist.tgz" || { merke "sicherung" "fehlgeschlagen – nichts verändert"; ende "fehler"; }
    merke "sicherung" "bisheriger Stand verschlüsselt gesichert"
  else merke "sicherung" "nicht nötig"; fi
  echo "$NEUES" > "$AP/neues"
  ;;
hochladen|zurueck)
  if [ "$PHASE" = "zurueck" ]; then QUELLE="$AP/alt"; "${FTP[@]}" --list-only "$BASIS/" 2>/dev/null | tr -d '\r' | sort > "$AP/wurzel-vorher"; else QUELLE="$AP/final"; fi
  zurueck_alle() { while IFS='|' read -r pfad key art kurz; do [ -f "$AP/ist/$pfad" ] && lade_hoch "$AP/ist/$pfad" "$pfad"; done < <(ziele | tac); }
  if [ "$PHASE" = "hochladen" ] && [ "$(cat "$AP/neues" 2>/dev/null)" != "1" ]; then merke "hochladen" "nichts zu tun"; else
    while IFS='|' read -r pfad key art kurz; do
      [ -f "$QUELLE/$pfad" ] || { merke "hochladen-$kurz" "Quelle fehlt"; [ "$PHASE" = "hochladen" ] && zurueck_alle; ende "fehler"; }
      lade_hoch "$QUELLE/$pfad" "$pfad" || { merke "hochladen-$kurz" "fehlgeschlagen: $(sauber < "$AP/fehler")"; [ "$PHASE" = "hochladen" ] && { zurueck_alle; merke "ruecknahme" "bisheriger Stand wiederhergestellt"; }; ende "fehler"; }
    done < <(ziele)
    merke "hochladen" "$(ziele | wc -l | tr -d ' ') Dateien ausgetauscht"
  fi
  sleep "${WB_WARTEN:-4}"; OK=1
  while IFS='|' read -r pfad key art kurz; do
    hole "$pfad" "$AP/nach" && [ "$(sha256sum < "$AP/nach" | cut -d' ' -f1)" = "$(sha256sum < "$QUELLE/$pfad" | cut -d' ' -f1)" ] || { OK=0; merke "nachpruefung-$kurz" "Datei auf dem Server stimmt nicht"; }
    if [ "$art" != "php" ] && [ "$art" != "conf" ]; then [ "$("${WEB[@]}" ${WB_CACERT_WEB:+--cacert "$WB_CACERT_WEB"} "$SITE/$pfad?p=$RANDOM" 2>/dev/null | sha256sum | cut -d' ' -f1)" = "$(sha256sum < "$QUELLE/$pfad" | cut -d' ' -f1)" ] || { OK=0; merke "abruf-$kurz" "Website liefert nicht die neue Datei"; }; fi
  done < <(ziele)
  gesund || { sleep 6; gesund; } || { OK=0; merke "nachher" "Anwendung antwortet nicht wie erwartet"; }
  # zweite Prüfung nach Ablauf eines möglichen Programm-Zwischenspeichers des Webservers (OPcache): erst dann ist sicher der neue Stand aktiv
  if [ "$OK" = "1" ]; then sleep "${WB_WARTEN2:-65}"; gesund || { sleep 6; gesund; } || { OK=0; merke "nachher-2" "Anwendung antwortet nach der Wartezeit nicht wie erwartet"; }; fi
  # erwartete Antworten nach dem Austausch (nur beim Bereitstellen): Abweichung = automatisch zurück
  if [ "$PHASE" = "hochladen" ] && [ "$OK" = "1" ] && [ -f "$AP/paket/erwartung.txt" ]; then
    while IFS='|' read -r epfad ecode ekurz; do
      ECODE="$("${WEB[@]}" ${WB_CACERT_WEB:+--cacert "$WB_CACERT_WEB"} -o /dev/null -w '%{http_code}' "$SITE/$epfad?p=$RANDOM" 2>/dev/null)"
      [ "$ECODE" = "$ecode" ] || { OK=0; merke "erwartung-$ekurz" "Antwort $ECODE statt $ecode"; }
    done < <(grep -v '^#' "$AP/paket/erwartung.txt" | grep -v '^$')
    [ "$OK" = "1" ] && merke "erwartung" "alle erwarteten Antworten stimmen ($(grep -v '^#' "$AP/paket/erwartung.txt" | grep -c .))"
    if [ "$OK" = "1" ]; then if "${WEB[@]}" ${WB_CACERT_WEB:+--cacert "$WB_CACERT_WEB"} -D - -o /dev/null "$SITE/api/health?p=$RANDOM" 2>/dev/null | grep -qi '^x-powered-by:'; then merke "php-version" "wird weiterhin genannt (Hinweis, kein Fehler)"; else merke "php-version" "wird nicht mehr genannt"; fi; fi
  fi
  if [ "$OK" = "0" ]; then
    if [ "$PHASE" = "hochladen" ]; then zurueck_alle; sleep "${WB_WARTEN:-4}"; if gesund; then merke "ruecknahme" "bisheriger Stand wiederhergestellt, Anwendung gesund"; else merke "ruecknahme" "bisheriger Stand wiederhergestellt, Anwendung antwortet NICHT wie erwartet – bitte sofort prüfen"; fi; fi
    ende "fehler"
  fi
  merke "nachpruefung" "alle Dateien stimmen, Website liefert sie aus, Anwendung zweimal gesund"
  "${FTP[@]}" --list-only "$BASIS/" 2>/dev/null | tr -d '\r' | sort > "$AP/wurzel-nachher"
  if cmp -s "$AP/wurzel-vorher" "$AP/wurzel-nachher"; then merke "bestand" "Webverzeichnis sonst unverändert"; else merke "bestand" "Hinweis: Einträge im Webverzeichnis haben sich geändert ($(diff "$AP/wurzel-vorher" "$AP/wurzel-nachher" | grep -c '^[<>]'))"; fi
  rm -rf "$AP/paket" "$AP/ist" "$AP/final" "$AP/alt" "$NETRC"
  ende "ok"
  ;;
*) echo "Aufruf: wobis.sh entschluesseln [zurueck] | pruefen | hochladen | zurueck"; exit 2 ;;
esac

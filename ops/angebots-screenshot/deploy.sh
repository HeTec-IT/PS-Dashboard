#!/bin/bash
# HeTec Sales – Administrations-Optimierung (Auftrag Diego, 16.12.2026): vereinfachte Administration, feste Rollenstandards,
# Kontostatus unabhängig von Modulrechten, Ablehnen offener Anfragen, regionaler Shopwechsel (auch Hochformat), Wobis-Schutz standardmäßig aktiv,
# schnellere Netzwerkprüfung. Abgeleitet vom bewährten Austauschweg ops/zeiterfassung-2 (16.12.2026):
#   analyse      – NUR LESEND: Auswirkungen auf bestehende Mitarbeiter (Ergebnis nur verschlüsselt für den Empfängerschlüssel)
#   entschluesseln → pruefen (Serverstand = erwarteter Stand? Syntax? Datenbank? Sicherung der Dateien)
#   hochladen    – gezielte Datensicherung, Datenschritt (nur additiv bzw. mit Vorher-Sicherung), Dateien in sicherer Reihenfolge,
#                  Nachprüfung; bei Fehler automatisch zurück (Dateien + Datenschritt)
#   zurueck      – gesicherter Dateistand + Datenschritt rückgängig (aus der gezielten Sicherung)
# Zugangsdaten nur aus der Umgebung; nichts davon in Ausgabe oder Statusdatei. Keine Konfigurationsdatei mit Zugangsdaten wird verändert.
set -u
PHASE="${1:-}"
WB="${WB_DIR:-ops/angebots-screenshot}"; AP="${WB_ARBEIT:-/tmp/wb}"
HOST="${WB_FTP_HOST:-sxb1plzcpnl508182.prod.sxb1.secureserver.net}"; PORT="${WB_FTP_PORT:-21}"
SITE="${WB_SITE:-https://ps.hetec-gmbh.de}"; APP="${WB_APP:-o2}"; NETZ_CODE="${WB_NETZ_CODE:-401}"
CONFIG_REL="${WB_CONFIG_REL:-_hetec-sales/config/config-o2.php}"; APPROOT_REL="${WB_APPROOT_REL:-_hetec-live}"
STATUS="$WB/status.json"; LAUF="${GITHUB_RUN_ID:-lokal}"
umask 077; mkdir -p "$AP"
NETRC="$AP/netrc"; printf 'machine %s login %s password %s\n' "$HOST" "${FTP_USERNAME:-}" "${FTP_PASSWORD:-}" > "$NETRC"
FTP=(curl -sS --ssl-reqd --ftp-pasv --netrc-file "$NETRC" --connect-timeout 25 --max-time 180)
WEB=(curl -sS --max-time 40)
if [ -n "${WB_CACERT:-}" ]; then FTP+=(--cacert "$WB_CACERT"); fi
if [ -n "${WB_CACERT_WEB:-}" ]; then WEB+=(--cacert "$WB_CACERT_WEB"); fi
BASIS="ftp://$HOST:$PORT"

merke() { printf '{"schritt":"%s","ergebnis":"%s"}\n' "$1" "$(printf '%s' "$2" | tr -d '"\\' | tr '\n\r' '  ' | cut -c1-600)" >> "$AP/schritte"; echo "$1: $2"; }
sauber() { local t; t="$(cat)"; [ -n "${FTP_PASSWORD:-}" ] && t="${t//"$FTP_PASSWORD"/***}"; [ -n "${FTP_USERNAME:-}" ] && t="${t//"$FTP_USERNAME"/<benutzer>}"; printf '%s' "$t" | tr -d '"\\' | tr '\n\r' '  ' | cut -c1-160; }
ende() {
  runner_weg >/dev/null 2>&1
  mkdir -p "$WB"
  { printf '{"lauf":"%s","phase":"%s","zeit":"%s","gesamt":"%s","schritte":[' "$LAUF" "$PHASE" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1"; paste -sd, "$AP/schritte" 2>/dev/null; printf ']}\n'; } > "$STATUS"
  echo "GESAMT: $1"; [ "$1" = "ok" ] && exit 0 || exit 1
}
summe() { tr -d '\r' < "$1" | sha256sum | cut -d' ' -f1; }
ziele() { grep -v '^#' "$AP/paket/ziele.txt" | grep -v '^$'; }   # Zeilen: Serverpfad|Schlüssel|Art|Kurzname|neu (leer = vorhandene Datei)
hole() { "${FTP[@]}" "$BASIS/$1" -o "$2" 2>"$AP/fehler"; }
gesund() {
  local h c z
  h="$("${WEB[@]}" "$SITE/api/health?p=$RANDOM" 2>/dev/null | tr -d ' \n')"
  c="$("${WEB[@]}" -o /dev/null -w '%{http_code}' "$SITE/api/platform/$APP/netz?p=$RANDOM" 2>/dev/null)"
  z="$("${WEB[@]}" -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{}' "$SITE/api/zk/$APP/list?p=$RANDOM" 2>/dev/null)"
  printf 'health=%s netz=%s zk=%s' "$(printf '%s' "$h" | tr -cd 'A-Za-z0-9{}:",_-' | cut -c1-80)" "$c" "$z" > "$AP/gesund-diag" 2>/dev/null || true
  [ "$h" = '{"ok":true}' ] && [ "$c" = "$NETZ_CODE" ] && [ "$z" = "401" ]
}
lade_hoch() { # $1 lokale Datei, $2 Serverpfad – erst unter Zwischennamen, dann umbenennen (kein halb geschriebener Stand)
  local tmpn="$2.wb-$LAUF"
  "${FTP[@]}" -T "$1" "$BASIS/$tmpn" >/dev/null 2>"$AP/fehler" || return 1
  if "${FTP[@]}" -Q "RNFR $tmpn" -Q "RNTO $2" "$BASIS/" -o /dev/null 2>"$AP/fehler"; then return 0; fi
  "${FTP[@]}" -T "$1" "$BASIS/$2" >/dev/null 2>"$AP/fehler" || return 1
  "${FTP[@]}" -Q "-DELE $tmpn" "$BASIS/" -o /dev/null 2>/dev/null; return 0
}
loesche() { "${FTP[@]}" -Q "DELE $1" "$BASIS/" -o /dev/null 2>"$AP/fehler"; }
verschluessle() { # $1 Quelle, $2 Zielname (ohne Endung), $3 öffentlicher Schlüssel (Standard: Runner – nur der Runner mit den Secrets kann das öffnen)
  openssl rand -hex 32 > "$AP/sk"
  openssl enc -aes-256-cbc -pbkdf2 -iter 10000 -md sha256 -pass "file:$AP/sk" -in "$1" -out "$2.enc"
  openssl pkeyutl -encrypt -pubin -inkey "${3:-$WB/runner-pub.pem}" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -in "$AP/sk" -out "$2.key.enc"
  shred -u "$AP/sk" 2>/dev/null || rm -f "$AP/sk"
}
entschluessle() { # $1 Name (ohne Endung), $2 Zieldatei
  openssl pkeyutl -decrypt -inkey "$AP/priv.pem" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -in "$1.key.enc" -out "$AP/k.bin" 2>/dev/null || return 1
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 10000 -md sha256 -pass "file:$AP/k.bin" -in "$1.enc" -out "$2" 2>/dev/null || return 1
  shred -u "$AP/k.bin" 2>/dev/null || rm -f "$AP/k.bin"
}

# ── einmaliger Betriebsaufruf für die Datenbank: zufälliger Name, zufälliger Schlüssel (nur in diesem Lauf bekannt), danach gelöscht ──
runner_hoch() {
  RTOK="$(openssl rand -hex 32)"; RNAME="hs-betrieb-$(openssl rand -hex 12).php"
  local ds=""; [ -f "$AP/paket/datenschritt.json" ] && ds="$(base64 -w0 "$AP/paket/datenschritt.json")"
  sed -e "s/__HASH__/$(printf %s "$RTOK" | sha256sum | cut -d' ' -f1)/" -e "s#__CONFIG__#$CONFIG_REL#" -e "s#__APPROOT__#$APPROOT_REL#" -e "s/__PAPP__/$APP/" -e "s#__DATEN__#$ds#" "$AP/paket/runner/ops-runner.php" > "$AP/runner.php"
  php -l "$AP/runner.php" >/dev/null 2>&1 || return 1
  "${FTP[@]}" -T "$AP/runner.php" "$BASIS/$RNAME" >/dev/null 2>"$AP/fehler" || return 1
  echo "$RNAME" > "$AP/runner-name"
}
runner_ruf() { # $1 Aktion [$2 Zusatz-Parameter] → Antwort (JSON) in $AP/runner-antwort und auf stdout, Rückgabe = HTTP 200?
  local code; code="$("${WEB[@]}" --max-time 290 -o "$AP/runner-antwort" -w '%{http_code}' -H "X-T: $RTOK" "$SITE/$RNAME?a=$1${2:-}&p=$RANDOM" 2>/dev/null)"
  cat "$AP/runner-antwort" 2>/dev/null; [ "$code" = "200" ]
}
runner_weg() {
  [ -f "$AP/runner-name" ] || return 0
  local n; n="$(cat "$AP/runner-name")"
  "${FTP[@]}" -Q "DELE $n" "$BASIS/" -o /dev/null 2>/dev/null
  if "${FTP[@]}" --list-only "$BASIS/" 2>/dev/null | tr -d '\r' | grep -qxF "$n" || "${WEB[@]}" -H "X-T: ${RTOK:-x}" "$SITE/$n?a=pruefen" 2>/dev/null | grep -q '"migrationen"'; then
    merke "betriebsaufruf" "WARNUNG: Betriebsaufruf noch vorhanden – bitte $n im Webverzeichnis löschen"; return 1
  fi
  rm -f "$AP/runner-name" "$AP/runner.php"; RTOK=""
}
json() { python3 -c "import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {}, {'d': d}))" "$AP/runner-antwort" "$1" 2>/dev/null; }
geheimfrei() { # $1 Datei: keine Zugangsdaten darin
  local g; for g in "${FTP_PASSWORD:-}" "${DB_PASSWORD:-}" "${FTP_USERNAME:-}"; do [ ${#g} -ge 4 ] && grep -aqF -- "$g" "$1" && return 1; done; return 0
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
  merke "paket" "entschlüsselt, $(ziele | wc -l | tr -d ' ') Zieldateien, davon $(ziele | awk -F'|' '$5=="neu"' | wc -l | tr -d ' ') neu"
  ;;
analyse)
  [ -n "${FTP_USERNAME:-}" ] && [ -n "${FTP_PASSWORD:-}" ] || { merke "zugang" "fehlt"; ende "fehler"; }
  gesund || { merke "vorher" "Anwendung antwortet nicht wie erwartet – nichts verändert"; ende "fehler"; }
  merke "vorher" "Anwendung gesund"
  runner_hoch || { merke "analyse" "Betriebsaufruf nicht bereitgestellt: $(sauber < "$AP/fehler")"; ende "fehler"; }
  runner_ruf pruefen > /dev/null || { merke "datenbank" "Prüfung fehlgeschlagen: $(sauber < "$AP/runner-antwort")"; ende "fehler"; }
  merke "datenbank" "$(json "'PHP ' + d['php'] + ', Migrationen angewendet: ' + str(d['migrationen']['angewendet']) + ', offen: ' + (', '.join(d['migrationen']['offen']) or 'keine') + ', Profile: ' + str(d['mitarbeiter']) + ', Einzelrechte: ' + str(d['einzelrechte']) + ', Netzwerkschutz: ' + str(d['netz'])")"
  runner_ruf analyse > /dev/null || { merke "analyse" "fehlgeschlagen: $(sauber < "$AP/runner-antwort")"; ende "fehler"; }
  cp "$AP/runner-antwort" "$AP/analyse.json"
  runner_weg || ende "fehler"
  geheimfrei "$AP/analyse.json" || { merke "analyse" "Zugangsdaten im Ergebnis – verworfen"; rm -f "$AP/analyse.json"; ende "fehler"; }
  verschluessle "$AP/analyse.json" "$WB/analyse-$LAUF" "$WB/empfaenger-pub.pem" && shred -u "$AP/analyse.json" 2>/dev/null
  merke "analyse" "nur lesend, verschlüsselt abgelegt (analyse-$LAUF, $(wc -c < "$WB/analyse-$LAUF.enc" | tr -d ' ') Bytes)"
  ende "ok"
  ;;
pruefen)
  [ -n "${FTP_USERNAME:-}" ] && [ -n "${FTP_PASSWORD:-}" ] || { merke "zugang" "fehlt"; ende "fehler"; }
  gesund || { sleep 8; gesund; } || { merke "vorher" "Anwendung antwortet vor der Änderung nicht wie erwartet – nichts verändert ($(cat "$AP/gesund-diag" 2>/dev/null))"; ende "fehler"; }
  merke "vorher" "Anwendung gesund"
  "${FTP[@]}" --list-only "$BASIS/" 2>"$AP/fehler" | tr -d '\r' | sort > "$AP/wurzel-vorher" || { merke "verbindung" "fehlgeschlagen: $(sauber < "$AP/fehler")"; ende "fehler"; }
  mkdir -p "$AP/ist" "$AP/final"; NEUES=0; : > "$AP/ist/.neu-dateien"
  while IFS='|' read -r pfad key art kurz neu; do
    mkdir -p "$(dirname "$AP/ist/$pfad")" "$(dirname "$AP/final/$pfad")"
    if [ "$neu" = "neu" ]; then
      if hole "$pfad" "$AP/vorhanden"; then
        if [ "$(summe "$AP/vorhanden")" = "$(summe "$AP/paket/neu/$key")" ]; then cp "$AP/paket/neu/$key" "$AP/final/$pfad"; merke "bestand-$kurz" "bereits aktuell"
        else merke "bestand-$kurz" "neue Datei existiert bereits mit anderem Inhalt – nichts verändert"; ende "fehler"; fi
      else
        grep -q -E '\(78\)|550|not found|No such' "$AP/fehler" || { merke "bestand-$kurz" "Server nicht lesbar: $(sauber < "$AP/fehler") – nichts verändert"; ende "fehler"; }
        cp "$AP/paket/neu/$key" "$AP/final/$pfad"; echo "$pfad" >> "$AP/ist/.neu-dateien"; NEUES=1; merke "bestand-$kurz" "neu, noch nicht vorhanden"
      fi
    else
      hole "$pfad" "$AP/ist/$pfad" || { merke "bestand-$kurz" "Datei auf dem Server nicht lesbar – nichts verändert"; ende "fehler"; }
      IST="$(summe "$AP/ist/$pfad")"
      if [ "$IST" = "$(summe "$AP/paket/neu/$key")" ]; then cp "$AP/paket/neu/$key" "$AP/final/$pfad"; merke "bestand-$kurz" "bereits aktuell"
      elif [ "$IST" = "$(summe "$AP/paket/basis/$key")" ]; then cp "$AP/paket/neu/$key" "$AP/final/$pfad"; NEUES=1; merke "bestand-$kurz" "entspricht dem geprüften Ausgangsstand"
      else merke "bestand-$kurz" "weicht vom Ausgangsstand ab (Prüfsumme ${IST:0:12}, $(wc -c < "$AP/ist/$pfad" | tr -d ' ') Bytes) – nichts verändert"; ende "fehler"; fi
    fi
    case "$art" in
      php) php -l "$AP/final/$pfad" >/dev/null 2>&1 || { merke "syntax-$kurz" "PHP-Fehler – nichts verändert"; ende "fehler"; } ;;
      js) cp "$AP/final/$pfad" "$AP/pruef.js"; node --check "$AP/pruef.js" >/dev/null 2>&1 || { merke "syntax-$kurz" "JavaScript-Fehler – nichts verändert"; ende "fehler"; } ;;
    esac
  done < <(ziele)
  merke "syntax" "alle Dateien fehlerfrei"
  runner_hoch || { merke "datenbank" "Betriebsaufruf nicht bereitgestellt: $(sauber < "$AP/fehler") – nichts verändert"; ende "fehler"; }
  if ! runner_ruf pruefen > /dev/null; then merke "datenbank" "Prüfung fehlgeschlagen: $(sauber < "$AP/runner-antwort") – nichts verändert"; ende "fehler"; fi
  merke "datenbank" "$(json "'PHP ' + d['php'] + ', Migrationen angewendet: ' + str(d['migrationen']['angewendet']) + ', offen: ' + (', '.join(d['migrationen']['offen']) or 'keine') + ', Profile: ' + str(d['mitarbeiter']) + ', Einzelrechte: ' + str(d['einzelrechte']) + ', Netzwerkschutz: ' + str(d['netz'])")"
  [ "$(json "len(d['migrationen']['offen'])")" = "0" ] || { merke "datenbank" "unerwartet offene Migrationen – nichts verändert"; ende "fehler"; }
  runner_weg || ende "fehler"
  if [ "$NEUES" = "1" ]; then
    tar -czf "$AP/ist.tgz" -C "$AP/ist" . && verschluessle "$AP/ist.tgz" "$WB/sicherung-$LAUF" && echo "sicherung-$LAUF" > "$WB/sicherung-aktuell.txt" && rm -f "$AP/ist.tgz" || { merke "sicherung" "fehlgeschlagen – nichts verändert"; ende "fehler"; }
    merke "sicherung" "bisheriger Dateistand verschlüsselt gesichert ($(find "$AP/ist" -type f ! -name .neu-dateien | wc -l | tr -d ' ') Dateien, $(grep -c . "$AP/ist/.neu-dateien") neue Dateien vermerkt)"
  else merke "sicherung" "nicht nötig"; fi
  echo "$NEUES" > "$AP/neues"; echo "$LAUF" > "$AP/geprueft"
  ;;
hochladen|zurueck)
  if [ "$PHASE" = "hochladen" ] && [ ! -f "$AP/geprueft" ]; then merke "hochladen" "Prüfung nicht vollständig abgeschlossen – nichts verändert"; ende "fehler"; fi
  if [ "$PHASE" = "zurueck" ]; then QUELLE="$AP/alt"; "${FTP[@]}" --list-only "$BASIS/" 2>/dev/null | tr -d '\r' | sort > "$AP/wurzel-vorher"; mkdir -p "$AP/ist"; cp -a "$AP/alt/." "$AP/ist/"; else QUELLE="$AP/final"; fi
  # Rücknahme der Dateien in umgekehrter Reihenfolge (Oberfläche → Server), danach neue Dateien löschen
  zurueck_alle() {
    while IFS='|' read -r pfad key art kurz neu; do
      if [ -f "$AP/ist/$pfad" ]; then lade_hoch "$AP/ist/$pfad" "$pfad"
      elif grep -qxF "$pfad" "$AP/ist/.neu-dateien" 2>/dev/null; then loesche "$pfad"; fi
    done < <(ziele | tac)
  }
  # Datenschritt rückgängig (Einzelsperren aus der gezielten Sicherung zurück, Netzwerkschutz-Eintrag wie vorher)
  daten_zurueck() {
    [ -f "$AP/paket/datenschritt.json" ] || return 0   # Paket ohne Datenschritt: Datenbank wurde nicht verändert – nichts zurückzunehmen
    runner_hoch || { merke "daten-zurueck" "Betriebsaufruf nicht bereitgestellt"; return 1; }
    if runner_ruf datenzurueck > /dev/null && [ "$(json "d['ok']")" = "True" ]; then merke "daten-zurueck" "$(json "d.get('text', '')")"; else merke "daten-zurueck" "fehlgeschlagen: $(sauber < "$AP/runner-antwort")"; fi
    runner_weg
  }
  if [ "$PHASE" = "hochladen" ] && [ "$(cat "$AP/neues" 2>/dev/null)" != "1" ] && [ ! -f "$AP/paket/datenschritt.json" ]; then merke "hochladen" "nichts zu tun"; else
    if [ "$PHASE" = "zurueck" ]; then zurueck_alle; merke "zuruecknahme" "Dateien auf den gesicherten Stand gesetzt, neue Dateien entfernt"; daten_zurueck
    else
      # 1) gezielte Datensicherung + Datenschritt (vor dem Programmcode; der bisherige Code ist mit dem Ergebnis verträglich)
      if [ -f "$AP/paket/datenschritt.json" ]; then
        runner_hoch || { merke "datenschritt" "Betriebsaufruf nicht bereitgestellt: $(sauber < "$AP/fehler") – nichts verändert"; ende "fehler"; }
        if runner_ruf sichern > /dev/null && [ "$(json "d['ok']")" = "True" ]; then merke "sicherung-datenbank" "$(json "d['text']")"
        else merke "sicherung-datenbank" "fehlgeschlagen: $(sauber < "$AP/runner-antwort") – nichts verändert"; ende "fehler"; fi
        if runner_ruf anwenden > /dev/null && [ "$(json "d['ok']")" = "True" ]; then merke "datenschritt" "$(json "d['text']")"
        else merke "datenschritt" "fehlgeschlagen: $(sauber < "$AP/runner-antwort") – Datenbank unverändert (Vorgang in einer Transaktion)"; ende "fehler"; fi
        runner_weg || ende "fehler"
        gesund || { sleep 6; gesund; } || { merke "nach-datenschritt" "Anwendung antwortet nicht wie erwartet"; daten_zurueck; ende "fehler"; }
      fi
      # 2) Dateien: Server (PHP) zuerst, dann Oberfläche – Reihenfolge laut ziele.txt. Kurznamen „zuerst-…“ sind rein ergänzende
      #    Grundlagen (neue Methoden/Konstanten); danach Wartezeit, bis ein Programm-Zwischenspeicher (OPcache) sie sicher übernommen hat,
      #    damit kein neuer Aufrufer auf eine noch alte Grundlage trifft.
      STUFE1=0
      while IFS='|' read -r pfad key art kurz neu; do
        if [ "$STUFE1" = "1" ] && [ "${kurz#zuerst-}" = "$kurz" ]; then sleep "${WB_WARTEN_STUFE:-65}"; merke "stufe-1" "Grundlagen aktiv (Wartezeit Zwischenspeicher)"; STUFE1=2; fi
        [ "${kurz#zuerst-}" != "$kurz" ] && [ "$STUFE1" = "0" ] && STUFE1=1
        [ -f "$QUELLE/$pfad" ] || { merke "hochladen-$kurz" "Quelle fehlt"; zurueck_alle; daten_zurueck; ende "fehler"; }
        lade_hoch "$QUELLE/$pfad" "$pfad" || { merke "hochladen-$kurz" "fehlgeschlagen: $(sauber < "$AP/fehler")"; zurueck_alle; merke "ruecknahme" "bisheriger Dateistand wiederhergestellt"; daten_zurueck; ende "fehler"; }
      done < <(ziele)
      merke "hochladen" "$(ziele | wc -l | tr -d ' ') Dateien ausgetauscht bzw. neu angelegt"
    fi
  fi
  sleep "${WB_WARTEN:-4}"; OK=1
  while IFS='|' read -r pfad key art kurz neu; do
    if [ "$PHASE" = "zurueck" ] && [ ! -f "$QUELLE/$pfad" ]; then
      hole "$pfad" "$AP/nach" && { OK=0; merke "nachpruefung-$kurz" "neue Datei noch vorhanden"; }; continue
    fi
    hole "$pfad" "$AP/nach" && [ "$(sha256sum < "$AP/nach" | cut -d' ' -f1)" = "$(sha256sum < "$QUELLE/$pfad" | cut -d' ' -f1)" ] || { OK=0; merke "nachpruefung-$kurz" "Datei auf dem Server stimmt nicht"; }
    case "$art" in php|sql) ;; *) [ "$("${WEB[@]}" "$SITE/$pfad?p=$RANDOM" 2>/dev/null | sha256sum | cut -d' ' -f1)" = "$(sha256sum < "$QUELLE/$pfad" | cut -d' ' -f1)" ] || { OK=0; merke "abruf-$kurz" "Website liefert nicht die neue Datei"; } ;; esac
  done < <(ziele)
  gesund || { sleep 6; gesund; } || { OK=0; merke "nachher" "Anwendung antwortet nicht wie erwartet"; }
  # zweite Prüfung nach Ablauf eines möglichen Programm-Zwischenspeichers des Webservers (OPcache): erst dann ist sicher der neue Stand aktiv
  if [ "$OK" = "1" ]; then sleep "${WB_WARTEN2:-65}"; gesund || { sleep 6; gesund; } || { OK=0; merke "nachher-2" "Anwendung antwortet nach der Wartezeit nicht wie erwartet"; }; fi
  if [ "$OK" = "0" ]; then
    if [ "$PHASE" = "hochladen" ]; then zurueck_alle; daten_zurueck; G=1; for i in 1 2 3 4 5 6 7 8; do sleep "${WB_RUECK_WARTEN:-10}"; gesund && { G=0; break; }; done; if [ "$G" = "0" ]; then merke "ruecknahme" "bisheriger Stand wiederhergestellt (Dateien und Datenschritt), Anwendung gesund"; else merke "ruecknahme" "bisheriger Dateistand wiederhergestellt, Anwendung antwortet NICHT wie erwartet – bitte sofort prüfen"; fi; fi
    ende "fehler"
  fi
  merke "nachpruefung" "alle Dateien stimmen, Website liefert sie aus, Anwendung zweimal gesund"
  "${FTP[@]}" --list-only "$BASIS/" 2>/dev/null | tr -d '\r' | sort > "$AP/wurzel-nachher"
  if cmp -s "$AP/wurzel-vorher" "$AP/wurzel-nachher"; then merke "bestand" "Webverzeichnis sonst unverändert"; else merke "bestand" "Hinweis: Einträge im Webverzeichnis haben sich geändert ($(diff "$AP/wurzel-vorher" "$AP/wurzel-nachher" | grep -c '^[<>]'))"; fi
  rm -rf "$AP/paket" "$AP/ist" "$AP/final" "$AP/alt" "$NETRC"
  ende "ok"
  ;;
*) echo "Aufruf: deploy.sh entschluesseln [zurueck] | analyse | pruefen | hochladen | zurueck"; exit 2 ;;
esac

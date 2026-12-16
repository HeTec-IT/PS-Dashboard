#!/bin/bash
# HeTec Sales – Zeiterfassung 2.0 (Auftrag Diego, 16.12.2026): Datumseingabe, Feiertage, Arbeitszeitprüfung, digitaler Genehmigungsprozess.
# Abgeleitet vom bewährten Austauschweg ops/links-entfernen (15.12.2026), erweitert um
#   • neue Dateien (vorher nicht vorhanden → bei Rücknahme wieder gelöscht) und
#   • genau eine additive Datenbankmigration (0129) über einen einmaligen, schlüsselgeschützten Betriebsaufruf,
#     vorher gezielte Sicherung der betroffenen Tabelle + übliche Mandantensicherung (beides verschlüsselt im gesperrten Programmordner).
# Ablauf: entschluesseln → pruefen (Serverstand = erwarteter Stand? Syntax? Datenbankstand? Sicherung der Dateien) → hochladen
# (SQL-Datei, Sicherung DB, Migration, PHP in sicherer Reihenfolge, Oberfläche; Nachprüfung; bei Fehler automatisch zurück).
# Zugangsdaten nur aus der Umgebung; nichts davon in Ausgabe oder Statusdatei. Keine Konfigurationsdatei wird verändert.
# Der neue Genehmigungsprozess bleibt nach der Veröffentlichung AUS (Einstellung zk.aktiv fehlt = aus), Testmodus AN.
set -u
PHASE="${1:-}"
WB="${WB_DIR:-ops/zeiterfassung-2}"; AP="${WB_ARBEIT:-/tmp/wb}"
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

# ── einmaliger Betriebsaufruf für die Datenbank: zufälliger Name, zufälliger Schlüssel (nur in diesem Lauf bekannt), danach gelöscht ──
runner_hoch() {
  RTOK="$(openssl rand -hex 32)"; RNAME="zk-betrieb-$(openssl rand -hex 12).php"
  sed -e "s/__HASH__/$(printf %s "$RTOK" | sha256sum | cut -d' ' -f1)/" -e "s#__CONFIG__#$CONFIG_REL#" -e "s#__APPROOT__#$APPROOT_REL#" "$AP/paket/runner/migration-runner.php" > "$AP/runner.php"
  php -l "$AP/runner.php" >/dev/null 2>&1 || return 1
  "${FTP[@]}" -T "$AP/runner.php" "$BASIS/$RNAME" >/dev/null 2>"$AP/fehler" || return 1
  echo "$RNAME" > "$AP/runner-name"
}
runner_ruf() { # $1 Aktion → Antwort (JSON) auf stdout, Rückgabe = HTTP 200?
  local code; code="$("${WEB[@]}" --max-time 290 -o "$AP/runner-antwort" -w '%{http_code}' -H "X-T: $RTOK" "$SITE/$RNAME?a=$1&p=$RANDOM" 2>/dev/null)"
  cat "$AP/runner-antwort" 2>/dev/null; [ "$code" = "200" ]
}
runner_weg() {
  [ -f "$AP/runner-name" ] || return 0
  local n; n="$(cat "$AP/runner-name")"
  "${FTP[@]}" -Q "DELE $n" "$BASIS/" -o /dev/null 2>/dev/null
  # gelöscht? (Verzeichnisliste) und nicht mehr ausführbar? (Antwort enthält keine Betriebsdaten)
  if "${FTP[@]}" --list-only "$BASIS/" 2>/dev/null | tr -d '\r' | grep -qxF "$n" || "${WEB[@]}" -H "X-T: ${RTOK:-x}" "$SITE/$n?a=pruefen" 2>/dev/null | grep -q '"migrationen"'; then
    merke "betriebsaufruf" "WARNUNG: Betriebsaufruf noch vorhanden – bitte $n im Webverzeichnis löschen"; return 1
  fi
  rm -f "$AP/runner-name" "$AP/runner.php" "$AP/runner-antwort"; RTOK=""
}
json() { python3 -c "import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {}, {'d': d}))" "$AP/runner-antwort" "$1" 2>/dev/null; }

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
pruefen)
  [ -n "${FTP_USERNAME:-}" ] && [ -n "${FTP_PASSWORD:-}" ] || { merke "zugang" "fehlt"; ende "fehler"; }
  gesund || { merke "vorher" "Anwendung antwortet vor der Änderung nicht wie erwartet – nichts verändert"; ende "fehler"; }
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
  # Datenbankstand: alle vorhandenen Migrationen angewendet, keine offen (sonst Abbruch ohne Änderung)
  runner_hoch || { merke "datenbank" "Betriebsaufruf nicht bereitgestellt: $(sauber < "$AP/fehler") – nichts verändert"; ende "fehler"; }
  if ! runner_ruf pruefen > /dev/null; then merke "datenbank" "Prüfung fehlgeschlagen: $(sauber < "$AP/runner-antwort") – nichts verändert"; ende "fehler"; fi
  merke "datenbank" "$(json "'PHP ' + d['php'] + ', Migrationen angewendet: ' + str(d['migrationen']['angewendet']) + ', offen: ' + (', '.join(d['migrationen']['offen']) or 'keine') + ', Zeitkorrekturen: ' + str(d['zk_corrections']) + ', neue Spalten ' + d['neue_spalten'] + ', neue Tabellen ' + d['neue_tabellen']")"
  OFFEN="$(json "len(d['migrationen']['offen'])")"
  [ "$OFFEN" = "0" ] || { merke "datenbank" "unerwartet offene Migrationen – nichts verändert"; ende "fehler"; }
  runner_weg || ende "fehler"
  if [ "$NEUES" = "1" ]; then
    tar -czf "$AP/ist.tgz" -C "$AP/ist" . && verschluessle "$AP/ist.tgz" "$WB/sicherung-$LAUF" && echo "sicherung-$LAUF" > "$WB/sicherung-aktuell.txt" && rm -f "$AP/ist.tgz" || { merke "sicherung" "fehlgeschlagen – nichts verändert"; ende "fehler"; }
    merke "sicherung" "bisheriger Dateistand verschlüsselt gesichert ($(find "$AP/ist" -type f ! -name .neu-dateien | wc -l | tr -d ' ') Dateien, $(grep -c . "$AP/ist/.neu-dateien") neue Dateien vermerkt)"
  else merke "sicherung" "nicht nötig"; fi
  echo "$NEUES" > "$AP/neues"
  ;;
hochladen|zurueck)
  if [ "$PHASE" = "zurueck" ]; then QUELLE="$AP/alt"; "${FTP[@]}" --list-only "$BASIS/" 2>/dev/null | tr -d '\r' | sort > "$AP/wurzel-vorher"; mkdir -p "$AP/ist"; cp -a "$AP/alt/." "$AP/ist/"; else QUELLE="$AP/final"; fi
  # Rücknahme: vorherige Dateien in umgekehrter Reihenfolge (Oberfläche → Zeit.php → … ), danach neue Dateien löschen. Datenbank bleibt (nur additiv).
  zurueck_alle() {
    while IFS='|' read -r pfad key art kurz neu; do
      if [ -f "$AP/ist/$pfad" ]; then lade_hoch "$AP/ist/$pfad" "$pfad"
      elif grep -qxF "$pfad" "$AP/ist/.neu-dateien" 2>/dev/null; then loesche "$pfad"; fi
    done < <(ziele | tac)
  }
  if [ "$PHASE" = "hochladen" ] && [ "$(cat "$AP/neues" 2>/dev/null)" != "1" ]; then merke "hochladen" "nichts zu tun"; else
    if [ "$PHASE" = "zurueck" ]; then zurueck_alle; merke "zuruecknahme" "Dateien auf den gesicherten Stand gesetzt, neue Dateien entfernt (Datenbank unverändert, nur additive Erweiterung)"
    else
      MIG=0
      while IFS='|' read -r pfad key art kurz neu; do
        [ -f "$QUELLE/$pfad" ] || { merke "hochladen-$kurz" "Quelle fehlt"; zurueck_alle; ende "fehler"; }
        lade_hoch "$QUELLE/$pfad" "$pfad" || { merke "hochladen-$kurz" "fehlgeschlagen: $(sauber < "$AP/fehler")"; zurueck_alle; merke "ruecknahme" "bisheriger Dateistand wiederhergestellt"; ende "fehler"; }
        # direkt nach der (ersten) SQL-Datei: Datenbank sichern und Migration anwenden – BEVOR neuer Programmcode die neuen Spalten nutzt
        if [ "$art" = "sql" ] && [ "$MIG" = "0" ]; then
          MIG=1
          runner_hoch || { merke "migration" "Betriebsaufruf nicht bereitgestellt: $(sauber < "$AP/fehler")"; zurueck_alle; merke "ruecknahme" "bisheriger Dateistand wiederhergestellt"; ende "fehler"; }
          OFFEN=""; runner_ruf pruefen > /dev/null && OFFEN="$(json "','.join(d['migrationen']['offen']) or 'keine'")"
          case "$OFFEN" in 0129_zeiterfassung_genehmigung.sql|keine) ;; *) merke "migration" "unerwarteter Stand: $(sauber < "$AP/runner-antwort")"; zurueck_alle; merke "ruecknahme" "bisheriger Dateistand wiederhergestellt"; ende "fehler" ;; esac
          if runner_ruf sichern > /dev/null && [ "$(json "d['ok']")" = "True" ]; then
            merke "sicherung-datenbank" "$(json "'gezielt: zk_corrections ' + str(d['gezielt']['zeilen']) + ' Zeilen (' + d['gezielt']['datei'] + ', Prüfsumme ' + d['gezielt']['sha256'][:12] + ') · Mandanten: ' + ', '.join(k + ' ' + (str(v['zeilen']) + ' Zeilen' if 'zeilen' in v else 'FEHLER ' + v.get('fehler','')) for k, v in d['mandanten'].items())")"
          else merke "sicherung-datenbank" "fehlgeschlagen: $(sauber < "$AP/runner-antwort")"; zurueck_alle; merke "ruecknahme" "bisheriger Dateistand wiederhergestellt, Datenbank unverändert"; ende "fehler"; fi
          if runner_ruf anwenden > /dev/null && [ "$(json "d['ok']")" = "True" ]; then
            merke "migration" "$(json "'neu angewendet: ' + (', '.join(d.get('neu_angewendet', [])) or d.get('hinweis', 'keine')) + ' · neue Spalten ' + d['neue_spalten'] + ' · neue Tabellen ' + d['neue_tabellen'] + ' · offen: ' + (', '.join(d['migrationen']['offen']) or 'keine')")"
          else merke "migration" "fehlgeschlagen: $(sauber < "$AP/runner-antwort")"; zurueck_alle; merke "ruecknahme" "bisheriger Dateistand wiederhergestellt; Datenbank: Sicherung siehe oben"; ende "fehler"; fi
          runner_weg || { zurueck_alle; ende "fehler"; }
          gesund || { sleep 6; gesund; } || { merke "nach-migration" "Anwendung antwortet nicht wie erwartet"; zurueck_alle; ende "fehler"; }
          merke "nach-migration" "Anwendung (bisheriger Programmstand) mit erweiterter Datenbank gesund"
        fi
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
    # nach der Rücknahme kann der Programm-Zwischenspeicher (OPcache) noch bis zu ~60 s den fehlerhaften Stand liefern → mehrfach prüfen
    if [ "$PHASE" = "hochladen" ]; then zurueck_alle; G=1; for i in 1 2 3 4 5 6 7 8; do sleep "${WB_RUECK_WARTEN:-10}"; gesund && { G=0; break; }; done; if [ "$G" = "0" ]; then merke "ruecknahme" "bisheriger Dateistand wiederhergestellt, Anwendung gesund (Datenbank bleibt erweitert – nur additiv, mit bisherigem Programmstand verträglich)"; else merke "ruecknahme" "bisheriger Dateistand wiederhergestellt, Anwendung antwortet NICHT wie erwartet – bitte sofort prüfen"; fi; fi
    ende "fehler"
  fi
  merke "nachpruefung" "alle Dateien stimmen, Website liefert sie aus, Anwendung zweimal gesund"
  "${FTP[@]}" --list-only "$BASIS/" 2>/dev/null | tr -d '\r' | sort > "$AP/wurzel-nachher"
  if cmp -s "$AP/wurzel-vorher" "$AP/wurzel-nachher"; then merke "bestand" "Webverzeichnis sonst unverändert"; else merke "bestand" "Hinweis: Einträge im Webverzeichnis haben sich geändert ($(diff "$AP/wurzel-vorher" "$AP/wurzel-nachher" | grep -c '^[<>]'))"; fi
  rm -rf "$AP/paket" "$AP/ist" "$AP/final" "$AP/alt" "$NETRC"
  ende "ok"
  ;;
*) echo "Aufruf: deploy.sh entschluesseln [zurueck] | pruefen | hochladen | zurueck"; exit 2 ;;
esac

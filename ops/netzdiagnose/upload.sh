#!/bin/bash
# HeTec Sales – Netzdiagnose bereitstellen oder entfernen.
# Fasst ausschließlich den Ordner /netzdiagnose/ im Webverzeichnis an (drei feste Dateien). Keine Datenbank, kein Programm.
# FTPS (TLS erzwungen, Zertifikat und Hostname geprüft). Zugangsdaten nur aus der Umgebung, nie in Ausgabe oder Statusdatei.
# Aufruf: upload.sh bereitstellen|entfernen   -> schreibt ops/netzdiagnose/status.json (ohne Geheimnisse)
set -u
MODUS="${1:-bereitstellen}"
HOST="${ND_FTP_HOST:-sxb1plzcpnl508182.prod.sxb1.secureserver.net}"
PORT="${ND_FTP_PORT:-21}"
SITE="${ND_SITE:-https://ps.hetec-gmbh.de}"
QUELLE="${ND_QUELLE:-netzdiagnose}"
STATUS="${ND_STATUS:-ops/netzdiagnose/status.json}"
ORDNER="netzdiagnose"
DATEIEN=(index.html diagnose.js diagnose.css)

umask 077
TMP="$(mktemp -d)"; NETRC="$TMP/netrc"
trap 'rm -rf "$TMP"' EXIT
printf 'machine %s login %s password %s\n' "$HOST" "${FTP_USERNAME:-}" "${FTP_PASSWORD:-}" > "$NETRC"
FTP=(curl -sS --ssl-reqd --ftp-pasv --netrc-file "$NETRC" --connect-timeout 25 --max-time 90)
[ -n "${ND_CACERT:-}" ] && FTP+=(--cacert "$ND_CACERT")
BASIS="ftp://$HOST:$PORT"

SCHRITTE=()
merke() { SCHRITTE+=("$(printf '{"schritt":"%s","ergebnis":"%s"}' "$1" "$2")"); echo "$1: $2"; }
sauber() {
  local t; t="$(cat)"
  [ -n "${FTP_PASSWORD:-}" ] && t="${t//"$FTP_PASSWORD"/***}"
  [ -n "${FTP_USERNAME:-}" ] && t="${t//"$FTP_USERNAME"/<benutzer>}"
  printf '%s' "$t" | tr -d '"\\' | tr '\n\r' '  ' | cut -c1-200
}
ende() {
  local gesamt="$1"
  mkdir -p "$(dirname "$STATUS")"
  { printf '{"modus":"%s","zeit":"%s","gesamt":"%s","schritte":[' "$MODUS" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$gesamt"
    local IFS=,; printf '%s' "${SCHRITTE[*]}"; printf ']}\n'; } > "$STATUS"
  echo "GESAMT: $gesamt"
  [ "$gesamt" = "ok" ] && exit 0 || exit 1
}
wurzel_liste() { "${FTP[@]}" "$BASIS/" 2>"$TMP/fehler" > "$TMP/roh" || return 1; tr -d '\r' < "$TMP/roh" | grep -v -e " $ORDNER\$" -e ' \.\.\?$' | sort; }
ordner_namen() { "${FTP[@]}" --list-only "$BASIS/$ORDNER/" 2>"$TMP/fehler" > "$TMP/roh2" || return 1; tr -d '\r' < "$TMP/roh2" | grep -v '^\.\.\?$' | sort; }
entferne_alles() {
  local q=(); for f in "${DATEIEN[@]}"; do q+=(-Q "-DELE /$ORDNER/$f"); done
  "${FTP[@]}" "${q[@]}" -Q "-RMD /$ORDNER" "$BASIS/" >/dev/null 2>"$TMP/fehler"
}

[ -n "${FTP_USERNAME:-}" ] && [ -n "${FTP_PASSWORD:-}" ] || { merke "zugang" "fehlt"; ende "fehler"; }

# 1 Verbindung und Bestand des Webverzeichnisses vorher (ohne den Diagnoseordner)
if ! wurzel_liste > "$TMP/vorher"; then merke "verbindung" "fehlgeschlagen: $(sauber < "$TMP/fehler")"; ende "fehler"; fi
[ -s "$TMP/vorher" ] || { merke "verbindung" "Webverzeichnis leer oder nicht lesbar – Abbruch"; ende "fehler"; }
merke "verbindung" "ok, TLS und Zertifikat geprüft, $(wc -l < "$TMP/vorher" | tr -d ' ') Einträge im Webverzeichnis"

# 2 Zielordner: darf nur fehlen oder ausschließlich die drei Diagnose-Dateien enthalten
VORHANDEN=0
if ordner_namen > "$TMP/ziel"; then
  VORHANDEN=1
  FREMD="$(grep -vxF -e index.html -e diagnose.js -e diagnose.css "$TMP/ziel" | wc -l | tr -d ' ')"
  if [ "$FREMD" != "0" ]; then merke "zielordner" "enthält $FREMD fremde Einträge – nichts verändert"; ende "fehler"; fi
  merke "zielordner" "vorhanden, nur Diagnose-Dateien"
else
  merke "zielordner" "noch nicht vorhanden"
fi

if [ "$MODUS" = "entfernen" ]; then
  if [ "$VORHANDEN" = "1" ]; then entferne_alles; fi
  if ordner_namen > "$TMP/ziel2"; then merke "entfernen" "Ordner noch vorhanden"; ende "fehler"; fi
  merke "entfernen" "Ordner /$ORDNER/ ist entfernt"
else
  # 3 Quelle: genau die drei Dateien
  for f in "${DATEIEN[@]}"; do [ -s "$QUELLE/$f" ] || { merke "quelle" "Datei $f fehlt"; ende "fehler"; }; done
  ANZAHL="$(find "$QUELLE" -mindepth 1 | wc -l | tr -d ' ')"
  [ "$ANZAHL" = "3" ] || { merke "quelle" "unerwartete Dateien im Quellordner ($ANZAHL)"; ende "fehler"; }
  # 4 Hochladen
  for f in "${DATEIEN[@]}"; do
    if ! "${FTP[@]}" --ftp-create-dirs -T "$QUELLE/$f" "$BASIS/$ORDNER/$f" >/dev/null 2>"$TMP/fehler"; then
      merke "hochladen" "$f fehlgeschlagen: $(sauber < "$TMP/fehler")"
      [ "$VORHANDEN" = "0" ] && entferne_alles
      ende "fehler"
    fi
  done
  merke "hochladen" "3 Dateien nach /$ORDNER/"
  # 5 Abruf über die Website: Inhalt muss byte-genau stimmen (sonst greift eine Umleitung der Anwendung)
  PASST=1
  for ziel in "index.html:$ORDNER/" "index.html:$ORDNER/index.html" "diagnose.js:$ORDNER/diagnose.js" "diagnose.css:$ORDNER/diagnose.css"; do
    f="${ziel%%:*}"; pfad="${ziel#*:}"
    SOLL="$(sha256sum < "$QUELLE/$f" | cut -d' ' -f1)"
    IST="$(curl -sS --max-time 30 ${ND_CACERT:+--cacert "$ND_CACERT"} "$SITE/$pfad?p=$RANDOM" 2>/dev/null | sha256sum | cut -d' ' -f1)"
    [ "$SOLL" = "$IST" ] || { PASST=0; merke "abruf" "/$pfad liefert nicht die hochgeladene Datei"; }
  done
  if [ "$PASST" = "0" ]; then
    if [ "$VORHANDEN" = "0" ]; then entferne_alles; merke "ruecknahme" "Ordner wieder entfernt"; fi
    ende "fehler"
  fi
  merke "abruf" "$SITE/$ORDNER/ liefert alle Dateien unverändert"
fi

# 6 Bestand des Webverzeichnisses nachher: außer dem Diagnoseordner darf sich nichts geändert haben
wurzel_liste > "$TMP/nachher" || true
if cmp -s "$TMP/vorher" "$TMP/nachher"; then merke "bestand" "übrige Dateien und Ordner unverändert"
else merke "bestand" "ABWEICHUNG im Webverzeichnis außerhalb von /$ORDNER/ ($(diff "$TMP/vorher" "$TMP/nachher" | grep -c '^[<>]') Zeilen) – bitte prüfen"; ende "fehler"; fi
CODE="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 30 ${ND_CACERT:+--cacert "$ND_CACERT"} "$SITE/" 2>/dev/null)"
merke "startseite" "HTTP $CODE"
ende "ok"

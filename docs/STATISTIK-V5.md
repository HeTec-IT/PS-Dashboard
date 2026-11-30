# Statistik v5 – einheitliche Zählerlogik, Qualität, Vollbild-Statistik

Stand 30.11.2026 · o2 `index.html` **55.172** · Hall `index-neu.html` **56.0-beta.9** · Telekom `index.html` **57.12**
Wiederherstellungspunkt: Branch `backup/vor-statistik-v5-20261130` (beide Repos, Stand vor dem Patch).

## 1. Befund vor dem Patch

| | o2 (55.171 / Hall 56.0-beta.8) | Telekom (57.11) |
|---|---|---|
| Wann gezählt? | Datensatz erst beim **Fertigstellen/PDF**. Seite 2 startete nur eine lokale Sitzung; ohne Abschluss entstand **nach 2 Stunden** – und nur beim nächsten Öffnen *desselben* Tablets – eine Zeile „Abgebrochen“. | Lokale Sitzung startete beim **Öffnen der App** (bestätigt). Zentral gezählt nur beim Fertigstellen/PDF. Nach Seite 2 abgebrochene Beratungen wurden **nie** zentral gezählt; die lokalen „Abgebrochen“-Zeilen wurden nie übertragen (bei gesetztem Webhook ging „Abgebrochen“ an Power Automate). |
| Doppelzählung | Schutz über `useRef`-Boolean + gleiche ID; nach Reload/Fortsetzen neue ID. Ein vor dem Update geparktes und später abgeschlossenes Angebot konnte „Abgebrochen“ **und** Abschluss erzeugen. | **Keine ID** im Datensatz → jede Übertragung = neues Dokument: PDF + Fertigstellen, mehrfaches PDF-Teilen = **mehrere Zählungen**. |
| Offline | Puffer nur bei Fehlern; ein hängender Schreibvorgang (offline) ging beim Schließen verloren. | **Kein Puffer** – Fehler/Offline = Datensatz verloren. |
| Qualität | 8/10-Regel (`/10 ≥ 0,75`). Stift-Erkennung zählte **Radierer-Striche** mit (Feld leer, trotzdem „bestanden“); Anbieter „o2“ (2 Zeichen) zählte **nicht**, obwohl der grüne Punkt leuchtete. | identisch zu o2 (gleiche Abweichungen). |
| Leere Felder / Standardwerte | Agentenname/Datum sind keine Qualitätsfelder – kein Problem. | identisch |

## 2. Neue Zählerlogik (beide Marken identisch, `ps-stats.js`)

* **Zählung genau einmal**: beim ersten erfolgreichen Wechsel Seite 1 → Seite 2 („Zum Angebot“ oder „Überspringen“).
* **Zähl-ID** je Beratung (`ps2-` + 20 Zufallszeichen, pseudonym) = Dokument-ID in `analytics`. Sie wird **vor** dem Schreiben im Gerät gespeichert → Doppeltipp/parallele Anfragen erzeugen keine zweite ID.
* **Idempotent**: Anlage per `set(merge)` auf dieselbe ID; alle späteren Informationen (Ergebnis, Qualität, PDF, Abschluss, Pause, Abbruch, Archivierung) per `update()` auf **denselben** Datensatz – `update()` legt nie einen Teil-Datensatz an.
* **Dauerhafte Warteschlange** (localStorage, je Marke): Zählung bleibt bei Netzausfall, Neustart und App-Wechsel erhalten; automatische Wiederholung (sofort, bei „online“, beim Zurückkehren in die App, alle 20 s, Backoff). Zählungen werden **nie** verworfen.
* **Sichtbarkeit**: Sobald Seite 2 erreicht ist (online: wenige Sekunden). Offline ist die Zählung in der Statistik dieses Tablets sofort enthalten (Hinweis „noch nicht zentral gespeichert“).
* Zählpunkt, Mitarbeiter (UID), Standort werden nur bei der Anlage gesetzt und danach **nie überschrieben** (Zuordnung zum Zeitpunkt der Beratung).
* Neuladen ohne Wiederherstellen = neue Beratung; die alte bleibt gezählt (Status „abgebrochen“). Wiederherstellen (bewusste Pause, gespeichertes Angebot) = **Fortsetzen ohne Zählung** (Zähl-ID steht im Zwischenspeicher/Angebot).
* Kollege setzt gespeichertes Angebot fort → keine neue Zählung, Datensatz bleibt beim ursprünglichen Mitarbeiter.
* Gespeicherte Angebote aus der Zeit vor v5 (ohne Zähl-ID) werden beim Fertigstellen einmal gezählt.
* Entfernt: lokale 2-h-Sitzung (o2) und Sitzungsstart beim App-Öffnen (Telekom). Alte, noch offene o2-Sitzungen laufen einmalig wie bisher aus.

| Aktion | Zähler |
|---|---|
| App öffnen, neue Beratung, Seite 1 | 0 |
| Seite 2 erstmals erreicht | **+1** |
| Zurück/erneut Seite 2, Seite 3, PDF, Archivieren, Pausieren, Fortsetzen, Neuladen | 0 |
| Abbruch nach Seite 2 | 0 zusätzlich (bleibt gezählt) |

Statusfelder (`status`: laufend/pausiert/abgeschlossen/abgebrochen, `archiviert`, `archivStatus`) ändern die Anzahl nie. „laufend/pausiert“ ohne Abschluss > 12 h wird als „abgebrochen“ angezeigt.

## 3. Qualität

* 10 Felder der Bedarfsermittlung (Kundenname, Rufnummer, Anbieter, Hardware, Nutzung, Haushalt, Weitere Produkte, Fernsehen, Wi-Fi, Gesamtkosten). **Bestanden ab 8 von 10** (bestehende Regel, bestätigt).
* Feld erfüllt = **exakt der grüne Punkt auf Seite 1**: Text/Schnellauswahl ≥ 3 Zeichen bzw. ≥ 3 Netto-Stiftstriche, „Anbieter“ ≥ 2. Radierte Striche zählen nicht mehr. Pflichtfelder für „Zum Angebot“ (Kundentyp, Segment, DSL-Anbieter) sind getrennt und unverändert.
* Quote = bestanden ÷ durchgeführt × 100, Ziel 75 %. Ohne Felddaten (Altdaten, z. B. alte „Abgebrochen“-Zeilen) = **„nicht bewertbar“**, separat ausgewiesen und im Nenner enthalten (nicht versteckt).
* Qualität wird bei jedem erneuten Wechsel auf Seite 2 und beim Fertigstellen aktualisiert.

## 4. Vollbild-Statistik

Öffnen wie bisher (Admin: 📊; Mitarbeiter: „Meine Statistik“). Bildschirmfüllend, Schließen über „✕ Zurück zur Beratung“ (oder Esc), laufende Beratung bleibt unverändert.
Zeitraum: Heute · 7 Tage · 30 Tage · Monat · frei – alle Karten, Diagramme und Listen folgen ihm (Europe/Berlin, Sommer-/Winterzeit, Monats-/Jahreswechsel).
Karten: Durchgeführte Pencil Sellings (mit Vergleichszeitraum) · Beratungsqualität (Zielbalken 75 %, bestanden/nicht/nicht bewertbar) · Archivierte Beratungen (bestätigt, Quote, offen, fehlgeschlagen) · Beratungsstatus.
Diagramme: Quantität (Balken, bestanden als Teilmenge; ab 32 Tagen je Woche, ab 121 Tagen je Monat) · Qualität (Linie, Ziellinie 75 %, Abschnitte ohne Beratung bleiben leer, Werte per Antippen) · Bedarfsermittlung je Feld (schwächste zuerst).
Mitarbeitertabelle (Admin/Filialleitung) · Letzte archivierte Pencil Sellings mit Suche (Name/Rufnummer), „Meine | Standort“, Öffnen des PDFs. „Archiviert ✓“ nur nach bestätigter Ablage (Monitor „vollständig“ oder Prüfdienst `exists`).
Umfang: Admin = alle Standorte (filterbar); Filialleiter = Standort (falls die Firestore-Regeln es erlauben, sonst eigene); Mitarbeiter = eigene Beratungen. Die bisherige Statistik ist vollständig über „Weitere Auswertungen“ erreichbar.

## 5. Historische Daten

Nichts gelöscht oder umgeschrieben. Datensätze ohne `zv` = **Altdaten** (Hinweis in der Statistik, eingeschränkt vergleichbar). Mögliche Alt-Doppelzählungen (gleicher Mitarbeiter, gleiche Angaben, < 10 Min.) werden nur gezählt und angezeigt, nicht korrigiert. Ab 55.172 / 56.0-beta.9 / 57.12 gilt die neue Logik.

## 6. Nicht von hier prüfbar / offen

* **Firestore-Regeln für `analytics`** stehen nicht im Repo. Die App nutzt dieselben Rechte wie bisher (eigenes Dokument anlegen/überschreiben, `userUid` = eigene UID). Falls die Live-Regel `update` auf eigene Dokumente verbietet, bleiben Status-Nachträge in der Warteschlange (Zählung selbst ist davon nicht betroffen). Prüfung: Konsole → Firestore → Regeln, Block `analytics`.
* **Filialleiter-Standortansicht** braucht Leserecht `analytics where shopId == eigener Standort`; ohne Regel zeigt die App automatisch nur eigene Beratungen.
* Optionale serverseitige Absicherung (nicht eingespielt, nicht im Emulator getestet): bei `update` dürfen `userUid`, `countedAt`, `ts`, `shopId` nicht verändert werden.
* Live-Daten (historische Doppelzählungen, falsche Standorte) konnten ohne Zugang zur Datenbank nicht ausgewertet werden.

## 7. Tests

`node --test tests/zaehler.test.mjs` (19 Tests, ohne Browser) · `PS_BRAND=o2|telekom PS_FILE=index.html|index-neu.html node --test tests/e2e/statistik.e2e.mjs` (13 Browser-Tests über die echte Oberfläche) · bestehende `tests/e2e/archiv.e2e.mjs` (Archiv-Regression).

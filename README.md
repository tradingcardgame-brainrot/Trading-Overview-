# Trade Radar (Web)

Beobachtet bis zu 4 Aktien gleichzeitig in Echtzeit, zeichnet Unterstützung/Widerstand, Stop, Ziel,
Knock-out-Schwelle und alle Indikatoren ein. Alles ist rot/gelb/grün eingefärbt. Ein Scanner sucht
2× pro Handelstag aus ~600 Aktien die Top 10 für kurzfristige Hebeltrades. Ein Spielgeld-Depot
handelt automatisch nur nach diesen Signalen, damit du siehst, ob sie Plus machen.
Läuft komplett ohne KI und ohne Tokens.

## Einrichtung (einmalig)

1. **Öffentliches** GitHub-Repo anlegen (hier: `tradingcardgame-brainrot/Trading-Overview-`).
   (GitHub Pages ist im kostenlosen Plan nur für öffentliche Repos verfügbar. API-Keys landen nie im Repo.)
2. Repo → **Settings → Pages → Source: „GitHub Actions“**.
3. Repo → **Settings → Actions → General → Workflow permissions: „Read and write permissions“** → Save.
4. Repo → **Actions → „Trade Radar“ → Run workflow** (Modus `site`). Nach ca. 1 Minute ist die App online unter
   `https://tradingcardgame-brainrot.github.io/Trading-Overview-/`.
5. In der App unter ⚙︎ die beiden kostenlosen Keys eintragen:
   - **Twelve Data** (twelvedata.com → Sign up → API Keys): Kursverlauf + Echtzeit-Kurse US
   - **Finnhub** (finnhub.io → Get free API key): Echtzeit-Ticks per WebSocket (US)
6. iPhone: Seite in Safari öffnen → Teilen-Symbol → **„Zum Home-Bildschirm“** → startet wie eine App.

Ohne Keys: ⚙︎ → **Demo-Modus** (simulierte Kurse) zum Ausprobieren.

## Bedienung

- **Aktie eingeben → „+ Chart“**: bis zu 4 Charts; der Bildschirm teilt sich automatisch (1 / 2 / 4).
- **★** im Chart = Favorit. Favoriten stehen als Leiste oben, ein Tipp öffnet/schließt den Chart.
- **Spread** und **Hebel** direkt oben in der Leiste ändern. Backtests und Hebelrechnung werden sofort neu berechnet.
- **ⓘ** = Details: Plan, Hebel-/KO-Tabelle, warum der Score so ist, aktive Muster, Backtest.
- **Ampel/Klassisch** schaltet die Farben um. Zoomen mit +/− oder Mausrad, Verschieben durch Ziehen.

### Trade-Planer (Reiter „Trades“)

Im Chart auf **＋** tippen → die App schlägt Richtung, Einstieg (sofort / Limit / Ausbruch), Stop, Ziel, Hebel,
Einsatz (aus Kapital × Risiko %) und max. Haltedauer vor. Alles anpassbar, mit Warnungen in Ampelfarben.
**Trade starten** → die App überwacht live und meldet sich mit Ton, Banner und – falls erlaubt – Mitteilung:
„JETZT KAUFEN“, „JETZT VERKAUFEN – Ziel/Stop/Haltedauer/Börsenschluss“. Gekauft und verkauft wird **manuell**
in deinem Broker (Trade Republic hat keine offizielle Handels-Schnittstelle). Alle Trades landen im Journal.
Überwachung nur, solange die App geöffnet ist.

### Scanner aus der App starten

Reiter **Scanner → „Scanner jetzt starten“**. Braucht einmalig einen Fine-grained GitHub-Token
(nur dieses Repo, Berechtigung *Actions: Read and write*) – Anleitung in ⚙︎ unter „GitHub“.

### Farben

Alles wird an der vorgeschlagenen Richtung (LONG oder SHORT) gemessen:
**grün** = spricht für den Trade, **gelb** = neutral/unklar, **rot** = spricht dagegen.

- EMA 9 (dünn), EMA 21, EMA 50 (dick), VWAP (gestrichelt): Kurs auf der „richtigen“ Seite und Steigung passt → grün.
- RSI, MACD, Volumen, Bollinger: werden je Kerze nach ihrem Signal eingefärbt.
- Ziel-Grenze nach CRV (≥ 1,5 grün, 1–1,5 gelb, < 1 rot). Stop-Grenze nach Stärke und Abstand.
- Stop grün, wenn der Knock-out deines Hebels dahinter liegt. Die KO-Linie ist rot gestrichelt.
- Muster-Marker: grün = gleiche Richtung und bei dieser Aktie historisch positiv,
  rot = Gegenrichtung und historisch positiv (Warnung), gelb = historisch nicht belegt.
- Trefferquote/Ø R: grün nur, wenn das Ø-Ergebnis nach Spread positiv ist (mind. 30 Trades).

## Echtzeit – was geht kostenlos?

| Markt | Live im Browser | Quelle |
|---|---|---|
| US-Aktien | ja, Echtzeit | Twelve Data (Verlauf) + Finnhub-WebSocket (Ticks) |
| Deutsche/EU-Aktien | nein | nur verzögert über Scanner-Schnappschüsse (2× täglich) |

Deutsche Werte, die du verzögert sehen willst, in `config/settings.json → snapshot_symbols` eintragen.
Ohne Finnhub-Key fragt die App Twelve Data alle 3 Minuten ab (Free-Limit 8/min, 800/Tag).

## Kursquelle für Scanner, Depot und Session: Alpaca (einmalig einrichten)

Yahoo blockiert Anfragen von GitHub-Servern (HTTP 429). Deshalb nutzt der Scanner **Alpaca** (kostenlos, US-Aktien,
kein US-Wohnsitz nötig; gratis = volle Marktdaten 15 min verzögert + Echtzeit der Börse IEX):
1. alpaca.markets → Sign up → im Dashboard (Paper Trading) **API Keys → Generate** → *Key ID* und *Secret Key* kopieren.
2. Repo → **Settings → Secrets and variables → Actions → New repository secret**:
   `ALPACA_KEY_ID` = Key ID, dann noch einmal `ALPACA_SECRET_KEY` = Secret Key.
3. In der App: Scanner → „Scanner jetzt starten“.
Deutsche Aktien sind darüber nicht verfügbar.

## Scanner + Spielgeld-Depot (GitHub Actions)

Läuft automatisch Mo–Fr (Zeiten in `.github/workflows/radar.yml`, UTC):
- 15:20 und 18:30 UTC: offene Trades abrechnen → ~600 Aktien scannen → Top 10 → neue Spielgeld-Trades
- 16:45 und 21:20 UTC: Abrechnung nach Xetra- bzw. US-Schluss

Scanner-Stufen: 1) Liquidität, Kurs ≥ 5, passende Schwankung, Signal vorhanden, CRV ≥ 1, Hebel möglich →
2) die 40 stärksten mit 60 Tagen Historie, Tagestrend und Backtest nach Spread → 3) Rang nach Ø R
(bei wenig Trades abgeschwächt), Score-Stärke und CRV → Top 10.

Depot-Regeln (alle in `config/settings.json` änderbar, auch direkt auf github.com mit dem Stift-Symbol):
nur grüne Signale, 1 % Risiko pro Trade, höchster Hebel ≤ `max_leverage`, bei dem der KO hinter dem Stop liegt,
Ausstieg bei Ziel/Stop/KO oder spätestens zum Handelsschluss, Spread wird abgezogen.
Manuell starten: Actions → Trade Radar → Run workflow → `scan`.

## Fundamentaldaten aus deinem Analyzer

Pro Aktie eine Datei `site/data/fundamentals/TICKER.json`, z. B.
`{"free_cash_flow": 5.2e9, "revenue_growth": 0.12, "inventory_turnover": 7.1, "cash_conversion_cycle": 45, "debt_to_equity": 0.6}`.
Feldnamen/Schwellen: `site/core/fundamentals.js`. Gewicht im Score: 5 %.

## Ehrliche Hinweise

- Die Prozentzahl ist die **historische Trefferquote** ähnlicher Signale bei genau dieser Aktie (Backtest ~60 Tage,
  nach Spread) – keine Wahrscheinlichkeit für die Zukunft. Entscheidend ist **Ø Ergebnis in R**.
- Auf reinen Zufallskursen zeigt der Backtest für alle Bereiche ein negatives Ø R (≈ Kosten). Das Programm erfindet also keinen Vorteil.
- Yahoo-Daten im Scanner sind inoffiziell und können gedrosselt werden. Fehlgeschlagene Abrufe werden übersprungen und gezählt.
- GitHub startet geplante Läufe teils verspätet. Bei öffentlichen Repos ohne Aktivität können Zeitpläne nach längerer Zeit pausiert werden.
- Hebelrechnung = Näherung für Turbos/Knock-outs (Abstand zum KO ≈ 1/Hebel). Klassische Optionsscheine verhalten sich anders.
- Nutzungsbedingungen der kostenlosen Datenpläne (Twelve Data, Finnhub: private Nutzung) selbst prüfen.
- Kein Anlageberater, keine automatischen Orders.

## Dateien

```
site/            Web-App (wird auf GitHub Pages veröffentlicht)
  core/          Rechenkern (Indikatoren, Grenzen, Muster, Score, Backtest, Hebel, Farben) – auch vom Scanner genutzt
  data/          Ergebnisse von Scanner/Depot (automatisch)
scripts/         Scanner, Depot, Yahoo-Abruf (Node, läuft in GitHub Actions)
config/settings.json   Spread, Hebel, Depot-Regeln, Scanner-Filter, Aktienlisten
.github/workflows/radar.yml   Zeitplan + Veröffentlichung
```

## Neu (Dezember 2026)

- **Quartalszahlen-Warnung**: 📅-Hinweis im Chart, rote Ampel am Zahlen-Tag; der Scanner filtert Aktien mit Zahlen heute/morgen aus. Quelle: Finnhub-Kalender (App: dein Finnhub-Key; Scanner: optionales GitHub-Secret `FINNHUB_KEY` mit demselben Key).
- **Marktlage-Filter**: SPY + QQQ (VWAP, EMA21/50, Vortagesschluss). Signale gegen eine klare Marktlage werden abgeschwächt (↯), Anzeige oben im Live-Reiter.
- **Live-Anpassung**: ab +1 R Stop auf Einstieg, ab +1,5 R mitlaufend (1 ATR); Warnung, wenn das Signal kippt – in der App und per Telegram-Wächter. Der Backtest zeigt je Aktie, ob das Nachziehen dort historisch geholfen hat.
- **Tageslimit**: max. Trades pro Tag und Tagesverlust-Limit (⚙︎), danach sperrt der Trade-Planer. Spielgeld-Depot: 10 Trades / −3 %.
- **Kosten**: Gebühr pro Order (Trade Republic 1 €) fließt in Einsatz, Ergebnis und Backtest ein; Kosten-Check-Tabelle in ⚙︎, Kosten in R im Trade-Planer.
- **Schein-Rechner**: fairer Preis, KO/Basis und „Kauf bis“-Preis eines Knock-outs je Hebel (Detail-Ansicht, Trade-Planer, Scanner-Spalte „Schein ≈“), EUR/USD vom EZB-Referenzkurs.
- **Fundamentaldaten**: automatisch aus den SEC-Jahresabschlüssen (Umsatzwachstum, Margen, FCF, Verschuldung, Current Ratio, Lagerumschlag, Cash Conversion Cycle). Eigene Dateien in `site/data/fundamentals/` (ohne `"source": "SEC"`) haben Vorrang.
- **Wochenbericht** freitags 22:40 Uhr per Telegram.
- Universum nur noch S&P 500 + Nasdaq-100.
- **Dauer-Test-Bot** (`.github/workflows/daybot.yml`, `scripts/daybot.mjs`): handelt jeden US-Börsentag 15:30–22:00 Uhr automatisch mit dem Spielgeld-Depot. Zwei Läufe pro Tag (GitHub erlaubt max. 6 h), der zweite übernimmt den gespeicherten Stand. Wochenende/Feiertage: beendet sich selbst. Status + Start/Stopp im Depot-Reiter. Abschalten dauerhaft: `"daily_bot": false` in `config/settings.json` und den Workflow in GitHub deaktivieren.
- **Modi des Test-Bots** (Depot-Reiter): Safe (Standard), Leicht riskant, High Risk – Parameter in `config/settings.json` → `modes`. Umschalten startet `mode.yml`, der laufende Bot übernimmt den Modus innerhalb von ~1–2 min. Jeder Trade merkt sich seinen Modus (Auswertung je Modus im Depot und im Wochenbericht). Die frühere manuelle Spielgeld-Session ist entfernt.
- **Konter-Modus („1 Schritt weiter“)**: handelt nicht das offensichtliche Muster, sondern die Reaktion darauf – Falle (Muster scheitert → Gegenrichtung), Übertreibung (Bewegung schon gelaufen → Gegenrichtung), zweite Welle (Einstieg nach dem Rücksetzer). Logik in `site/core/second.js`, backtestbar; Detail-Ansicht zeigt die Konter-Statistik je Aktie. `radar.yml` Modus `research` testet die Idee auf ~150 US-Aktien (Ergebnis `site/data/research.json` + Telegram).
- **Swing-Modus (bis 1 Woche)**: Signale aus Tageskerzen (`site/core/swing.js`), Positionen bleiben über Nacht offen (Übernacht-Lücken und Knock-out-Lücken werden korrekt abgerechnet), Ausstieg spätestens nach 5 Handelstagen. Weiter Stop statt „Minus aussitzen“ ohne Grenze. News von Alpaca/Benzinga, bewertet mit einer einfachen Wortliste (`site/core/news.js`): als Filter, als Setup und als Notbremse für offene Positionen. Forschung: `radar.yml` Modus `research-swing` (Ergebnis `site/data/research-swing.json`).

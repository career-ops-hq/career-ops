# Mode: pipeline -- URL-inkorg (Second Brain)

Bearbetar URL:er till annonser som samlats i inkorgen, som standard `data/pipeline.md` under datarotens `{DATA_ROOT}`. Kandidaten lägger till URL:er när hen vill och kör sedan `/career-ops pipeline` för att bearbeta alla på en gång.

## Arbetsflöde

1. **Läs** inkorgen. Följ avsnittet "Which inbox" i `modes/pipeline.md` vid varje körning, före första sökningen: en fil användaren anger är inkorgen, annars den fil `scan.mjs` skriver till (`PIPELINE_PATH`, som även läser `CAREER_OPS_PIPELINE` ur datarotens `.env`, vilket en kontroll av enbart skalet missar). Den lösta sökvägen är `{INBOX}` (sök med `grep -n -m 20 '^- \[ \] ' data/pipeline.md`, där `data/pipeline.md` alltid byts mot `"{INBOX}"` inom citationstecken, på varje körning och inte bara för en spårfil, eftersom den relativa sökvägen följer arbetskatalogen, och sök igen efter varje omgång tills den bara visar poster som du lämnat kvar i Pending under den här körningen. En post med `needs_confirmation` förblir `- [ ]` och kommer tillbaka i varje sökning: hoppa över den och sluta när inget annat återstår. Fyller 20 poster omgången, kör sökningen igen utan `-m 20`, så att post 21 och senare inte döljs. Läs inte hela filen) -> hitta `- [ ]`-poster i sektionen "Väntande" / "Pending" / "Pendientes" / "Offen" / "Afventer"
2. **För varje väntande URL**:
   a. Reservera nästa löpande `REPORT_NUM` atomärt genom att köra `node reserve-report-num.mjs` (vid 3 eller fler URL:er: reservera hela omgången först med `node reserve-report-num.mjs --count N`, högst 50 per anrop, så dela upp större omgångar, innan agenterna startas) (och frigör sentinel-filen med `node reserve-report-num.mjs --release <num>` när rapporten är skriven, eller när URL:en markeras `- [!]` eller väntar på bekräftelse utan att någon rapport skrivs)
   b. **Hämta annonsen** med Playwright (`browser_navigate` + `browser_snapshot`) -> WebFetch -> WebSearch (för LinkedIn-URL:er gäller i stället LinkedIn-skyddet i `AGENTS.md`: försök aldrig WebFetch, och be om inklistrad text eller en arbetsgivarsida om annonsen inte laddas)
   c. Om URL:en inte är nåbar -> markera som `- [!]` med en anteckning och gå vidare
   d. **Kör hela auto-pipeline**: Utvärdering A-G (H vid poäng >= 4,5) -> Report .md -> PDF (om poäng >= 3,0) -> Tracker
   e. **Flytta från "Väntande" till "Bearbetade"**: `- [x] #NNN | URL | Företag | Roll | Score/5 | PDF ja/nej`
3. **Samtidighet beror på hämtningsverktyget.** Använder de kvarvarande URL:erna Playwright/MCP i webbläsaren (`browser_navigate` + `browser_snapshot`), bearbeta dem **en i taget**: flera agenter får aldrig dela en webbläsarsession, eftersom navigering och snapshots kan blandas ihop och utvärdera fel annons. Använder varje agent den isolerade CLI-extraktorn eller en reserv utan webbläsare, och orkestratorn kan garantera oberoende process- och sessionstillstånd, får 3+ URL:er köras med `run_in_background`, högst en URL per agent. Vid tvekan: kör sekventiellt.
4. **Till sist** visa en sammanfattande tabell:

```
| # | Företag | Roll | Score | PDF | Rekommenderad åtgärd |
```

## Format för pipeline.md

```markdown
## Väntande
- [ ] https://jobs.example.com/posting/123
- [ ] https://boards.greenhouse.io/company/jobs/456 | Company AB | Senior PM
- [!] https://private.url/job -- Fel: inloggning krävs

## Bearbetade
- [x] #143 | https://jobs.example.com/posting/789 | Acme AB | AI PM | 4.2/5 | PDF ja
- [x] #144 | https://boards.greenhouse.io/xyz/jobs/012 | BigCo | SA | 2.1/5 | PDF nej
```

> Obs: Sektionsrubrikerna kan vara på EN ("Pending"/"Processed"), ES ("Pendientes"/"Procesadas"), DE ("Offen"/"Verarbeitet"), DA ("Afventer"/"Behandlede") eller SV ("Väntande"/"Bearbetade"). Var flexibel vid läsning, trogen den befintliga stilen vid skrivning.

## Intelligent detektion av annonsen från URL:en

1. **Playwright (föredras):** `browser_navigate` + `browser_snapshot`. Fungerar med alla SPA:er.
   - **Tillval — CLI-extraktor (`scan.extractor: cli` i `config/profile.yml`):** kör `node browser-extract.mjs <url>` (`--mode jd`) i stället — kompakt `{ "url", "title", "text" }`, färre tokens (beror på jobbportalen). **Falla tyst tillbaka** till `browser_navigate` + `browser_snapshot` vid fel eller om den saknas.
2. **WebFetch (reserv):** För statiska sidor, eller när Playwright inte är tillgänglig.
3. **WebSearch (sista utväg):** Sök på sekundära portaler som indexerar annonsen.

**Specialfall:**
- **LinkedIn**: Kan kräva inloggning -> markera `[!]` och be kandidaten klistra in texten
- **PDF**: Om URL:en pekar på en PDF, läs den direkt med Read-verktyget
- **Prefixet `local:`**: Läs den lokala filen. Exempel: `local:jds/linkedin-pm-ai.md` -> läs `jds/linkedin-pm-ai.md` under `{DATA_ROOT}`
- **Platsbanken (Arbetsförmedlingen) / LinkedIn SE / Indeed / Jobbsafari**: Vanliga svenska portaler. Platsbankens annonser är strukturerade och lätta att läsa maskinellt, WebFetch räcker oftast. Playwright hanterar cookiebanners bra
- **Företagens egna karriärsidor**: Många svenska arbetsgivare annonserar på Teamtailor, Varbi, ReachMee eller Workday. De kan vara SPA:er: välj Playwright

## Automatisk numrering

1. Kör `node reserve-report-num.mjs` för att reservera nästa löpnummer atomärt (stdout returnerar `{###}`).
2. Skriv rapporten med det numret.
3. Frigör sentinel-filen med `node reserve-report-num.mjs --release {###}` när rapporten är skriven.

## Synkronisering av källor

Innan en URL bearbetas, kontrollera synkroniseringen:

```bash
node cv-sync-check.mjs
```

Vid osynk, varna kandidaten innan du fortsätter.

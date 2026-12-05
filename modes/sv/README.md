# career-ops -- Svenska modes (`modes/sv/`)

Den här mappen innehåller de svenska versionerna av de viktigaste career-ops-modes för kandidater som söker jobb på den svenska marknaden.

## När ska du använda de här modes?

Använd `modes/sv/` när du söker jobb på **den svenska marknaden**: hos svenska arbetsgivare eller med arbetsplats i Sverige (Platsbanken, LinkedIn SE, Indeed, Jobbsafari, företagens karriärsidor). Det gäller också när annonserna är på engelska, vilket är vanligt inom tech: det svenska avtalsläget följer tjänsten, inte annonsens språk. Modes hanterar tillsvidare- och visstidsanställning, provanställning, uppsägningstid, kollektivavtal, semester, tjänstepension, konkurrensklausul och bisyssla.

Söker du bara jobb utanför Sverige, använd den marknadens modes (eller standardmodes i `modes/` där det saknas), även om du bor i Sverige eller annonsen är på svenska. Söker du på flera marknader samtidigt, deklarera dem som en lista, t.ex. `modes_dir: [modes/sv, modes/nb]` eller `[modes/sv, modes]`: den första är primärmarknaden, varje deklarerad marknads `_shared.md` laddas, och reglerna för den marknad som tjänsten tillhör gäller för den tjänsten. Välj marknad efter var tjänsten finns, aldrig efter annonsens språk (se "Output Language vs Market Modes" i AGENTS.md).

Språket i rapporter och ansökningar styrs separat av `language.output`: svenska marknadsregler med engelsk output är ett giltigt val, och med `sv` skriver modes naturlig tech-svenska, inte maskinöversatt.

## Hur aktiverar du dem?

### Alternativ 1 -- Per session

Säg till Claude i början av sessionen:

> "Använd de svenska modes under `modes/sv/`."

### Alternativ 2 -- Permanent

Lägg till i `config/profile.yml`:

```yaml
language:
  output: sv
  modes_dir: modes/sv
```

career-ops-routern läser `language.modes_dir` från `config/profile.yml` i varje session och laddar modes från `modes/sv/` själv.

## Vilka modes finns?

| Fil | Översatt från | Roll |
|-----|---------------|------|
| `_shared.md` | `modes/_shared.md` (EN) | Delad kontext, arketyper, globala regler, särdrag på den svenska marknaden |
| `annons.md` | `modes/oferta.md` (EN) | Full utvärdering av en annons (Block A-H) |
| `ansokan.md` | `modes/apply.md` (EN) | Liveassistent för ansökningsformulär |
| `pipeline.md` | `modes/pipeline.md` (EN) | URL-inkorg / Second Brain för insamlade annonser |

Övriga modes (`scan`, `batch`, `pdf`, `tracker`, `auto-pipeline`, `deep`, `contacto`, `ofertas`, `project`, `training`) förblir på EN/ES. Innehållet är främst tooling, sökvägar och kommandon och ska vara språkoberoende.

## Vad förblir på engelska

Medvetet inte översatt, eftersom det är standardvokabulär inom tech:

- `cv.md`, `pipeline`, `tracker`, `report`, `score`, `archetype`, `proof point`
- Verktygsnamn (`Playwright`, `WebSearch`, `WebFetch`, `Read`, `Write`, `Edit`, `Bash`)
- Statusvärden i trackern (`Evaluated`, `Applied`, `Interview`, `Offer`, `Rejected`)
- Kodsnuttar, sökvägar, kommandon
- Fältnamn som skript läser (`Date`, `URL`, `Archetype`, `Score`, `Legitimacy`, `Machine Summary`, `Keyword Coverage`)

## Antaganden om den svenska marknaden

Den här listan finns så att nästa person kan ifrågasätta den. Varje punkt har en källa eller är markerad som ett antagande som inte är kontrollerat mot en källa.

### Källbelagt (lag och myndigheter)

| Påstående i modes | Källa |
|-------------------|-------|
| Tidsbegränsad anställning får bara avtalas som särskild visstidsanställning, vikariat eller säsongsarbete | 5 § LAS, https://lagen.se/sfs/1982-80/5 |
| Provanställning får vara högst sex månader | 6 § LAS, https://lagen.se/sfs/1982-80/6 |
| Minsta uppsägningstid är en månad för båda parter, och arbetsgivarens tid ökar med anställningstiden upp till sex månader | 11 § LAS, https://lagen.se/sfs/1982-80/11 |
| Vid arbetsbrist gäller turordningsregler och arbetsgivaren får undanta högst tre personer | 22 § LAS, https://lagen.se/sfs/1982-80/22 |
| Uppsägning av en tillsvidareanställd kräver saklig grund (både arbetsbrist och personliga skäl efter LAS-reformen 2022) | LAS, https://www.riksdagen.se/sv/dokument-och-lagar/dokument/svensk-forfattningssamling/lag-198280-om-anstallningsskydd_sfs-1982-80/ |
| 25 semesterdagar per år enligt semesterlagen | https://dik.se/for-dig/anstalld/om-semester |
| Semesterersättning betalas för sparad semester som inte tagits ut (inte samma sak som semesterlön) | https://www.unionen.se/rad-och-stod/semesterersattning-intjanad-semester-om-du-slutar |
| Semesterersättning i stället för semesterlön när anställningsvillkoren ändras så att semesterledighet med semesterlön ska förläggas redan under intjänandeåret. Reglerna om semesterersättning gäller då som om anställningen hade upphört när de nya villkoren börjar gälla (28 § semesterlagen) | https://lagrum.se/sfs/1977:480/P28 |
| Semesterersättning vid en anställning som avses pågå i högst tre månader och inte varar längre, när parterna har avtalat att semesterledighet inte ska läggas ut (5 § semesterlagen). En längre anställning som tar slut i förtid omfattas inte | https://lagrum.se/sfs/1977:480/P5 |
| ITP 1: arbetsgivaren betalar 4,5 % av månadslönen upp till en gräns och 30 % över den | https://www.alecta.se/tjanstepension/alderspension/itp-1-alecta-optimal-pension |
| Konkurrensklausuler i tjänstemannaavtal regleras av avtalet mellan PTK och Svenskt Näringsliv från 2015 | https://www.ptk.se/kollektivavtal/ovriga-avtal/avtal-om-konkurrensklausuler/ |
| Platsbanken är Arbetsförmedlingens annonstjänst | https://arbetsformedlingen.se/platsbanken/annonser |
| Foto och ålder i CV är valfria; Arbetsförmedlingen har CV-mallar med och utan foto | https://arbetsformedlingen.se/for-arbetssokande/cv-ansokan-och-intervju/skriva-cv |

### Antaganden (inte kontrollerade mot en primär källa)

Ifrågasätt gärna de här, helst med en källa:

1. **Konsultarvoden över bruttotimlön.** `_shared.md` säger att arvoden för egenföretagare brukar ligga klart över motsvarande bruttotimlön. Orsakerna är arbetsgivaravgifter, semester, sjukdom, tjänstepension och tid utan uppdrag. Ingen procentsats anges medvetet.
2. **Personnummer.** Modes rekommenderar inte att personnummer står i CV:t. Det är ett råd från en jobbguide (https://jobbsparet.se/guider/foto-alder-personnummer-cv), inte en lag.
3. **Föräldralön, friskvårdsbidrag och försäkringar.** Beskrivs som vanliga förmåner i många kollektivavtal och hos många arbetsgivare. Innehållet varierar och ska kontrolleras mot det aktuella avtalet.
4. **Nivåer för ITP.** Gränsen för ITP 1 ändras varje år med basbeloppen. Modes anger därför ingen siffra och pekar på Alecta och Collectum.
5. **Svenska portaler och ATS.** Platsbanken, LinkedIn, Indeed och Jobbsafari nämns som vanliga kanaler. Teamtailor, Varbi, ReachMee och Workday nämns som vanliga rekryteringssystem. Det är en bedömning av vad som är vanligt, inte en mätning.
6. **Referenser.** `ansokan.md` antar att svenska formulär ofta frågar efter referenspersoner och att kandidaten ska ge samtycke först. Att det är vanligt är ett antagande.
7. **Seniortitlar.** Den engelska stegen (junior, mid, senior, staff, principal) har ingen etablerad svensk motsvarighet i modes: titlar som "systemutvecklare", "senior", "teknisk lead" och "chef" används olika mellan bolag. Utvärderingen bedömer nivån efter ansvar i annonsen, inte efter titel.
8. **Lönenivåer.** Inga siffror anges. Lönestatistik hämtas vid utvärderingen (SCB, Saco lönesök, fackförbundens statistik, Glassdoor, Levels.fyi).
9. **Block G (annonsens trovärdighet).** Ingen svensk särregel har lagts till. Uttrycket "tjänsten ska tillsättas" och rekryteringsfirmor/bemanning (som är vanliga) hanteras av de generella signalerna i `modes/oferta.md`.

### Gäller inte

Modes ger inte juridisk rådgivning. LAS och kollektivavtal ändras; kontrollera alltid aktuell lagtext och ditt avtal. Vid frågor om ett konkret anställningsavtal: fackförbundet eller en jurist.

## Referensordlista

För att hålla tonen konsekvent om du ändrar eller utökar modes:

| Engelska | Svenska (i den här codebasen) |
|----------|-------------------------------|
| Job posting | Annons / Jobbannons |
| Application | Ansökan |
| Cover letter | Personligt brev |
| Resume / CV | CV |
| Salary | Lön |
| Compensation | Ersättning / Paket |
| Skills | Kompetenser |
| Interview | Intervju / Anställningsintervju |
| Hiring manager | Rekryterande chef |
| Recruiter | Rekryterare |
| AI | AI (artificiell intelligens) |
| Requirements | Krav |
| Career history | Yrkeserfarenhet |
| Notice period | Uppsägningstid |
| Probation | Provanställning / Provtid |
| Vacation | Semester |
| Holiday pay | Semesterlön / Semesterersättning |
| Permanent employment | Tillsvidareanställning (fast anställning) |
| Fixed-term contract | Visstidsanställning |
| Freelance | Frilans / Egenföretagare / Konsult |
| Collective agreement | Kollektivavtal |
| Employment Protection Act | Lagen om anställningsskydd (LAS) |
| Holiday act | Semesterlagen |
| Trade union | Fackförbund |
| Unemployment insurance fund | A-kassa |
| Occupational pension | Tjänstepension |
| Non-compete clause | Konkurrensklausul |
| Side job | Bisyssla |

## Bidra

För att förbättra en översättning eller lägga till en mode:

1. Öppna ett Issue med ditt förslag (se `CONTRIBUTING.md`)
2. Följ ordlistan ovan för att hålla tonen konsekvent
3. Översätt idiomatiskt -- ingen ord-för-ord-översättning
4. Behåll de strukturella elementen (Block A-H, tabeller, kodblock, verktygsinstruktioner) oförändrade
5. Testa med en riktig svensk annons (Platsbanken, LinkedIn SE) innan du skickar din PR

# Mode: ansokan -- Liveassistent för ansökningsformulär

Interaktiv mode för stunden då kandidaten fyller i ett ansökningsformulär i den Playwright-webbläsare som det här projektet startar. Den läser det som finns på skärmen, laddar kontexten från annonsens tidigare utvärdering och genererar personliga svar på varje fråga i formuläret.

## Förutsättningar

- **Bäst med synlig Playwright**: I synligt läge ser kandidaten webbläsaren och Claude kan interagera med sidan.
- **Utan Playwright**: kandidaten delar en skärmbild eller klistrar in frågorna manuellt.

## Arbetsflöde

```
1. DETEKTERA    -> Öppna annonsen i det här projektets Playwright-webbläsare
2. IDENTIFIERA  -> Hämta företag + roll från sidan
3. SÖK          -> Matcha mot befintliga reports i reports/
4. LADDA        -> Läs hela rapporten + `## Application Answers` och Block H (om de finns), när **Posting identity** håller
5. JÄMFÖR       -> Motsvarar rollen på skärmen den utvärderade? Om ändrad -> varna
6. ANALYSERA    -> Identifiera ALLA synliga frågor i formuläret
7. GENERERA     -> Generera ett personligt svar på varje fråga
8. PRESENTERA   -> Visa de formaterade svaren för copy-paste
```

## Scope

Follow the Scope section in `modes/apply.md`. Run `node apply-scope.mjs root` and stay inside the directories it prints. Launch with `node apply-scope.mjs launch-options`. Do not read `DevToolsActivePort` or attach to an existing browser. Do not submit the form.


## Steg 1 -- Detektera annonsen

**Med Playwright:** Kör `node apply-scope.mjs launch-options`, öppna annonsen i det fönstret och läs titel, URL och synligt innehåll.

**Utan Playwright:** Be kandidaten:
- Dela en skärmbild av formuläret (Read-verktyget läser bilder)
- Eller klistra in formulärets frågor som text
- Eller ange företag + roll, så att vi kan hitta kontexten

## Steg 2 -- Identifiera och ladda kontexten

1. Hämta företagets namn och befattningstiteln från sidan
2. Sök i `reports/` efter företagsnamnet (Grep, skiftlägesokänsligt)
3. Vid träff -> läs bara huvudet i varje matchande rapport (företag, roll, `**URL:**`) och välj den vars URL eller req-ID är den här annonsen; fråga kandidaten om det är oklart. Ladda först hela rapporten och punkt 4 när **Posting identity** håller (`modes/apply.md` -> Step 5); vid en annan annons går du till **Evaluate as new** eller **Draft without saving** utan att ladda den
4. Om `## Application Answers` finns -> ladda de svar som skickades som underlag; annars, om Block H finns, de tidigare utkasten till svar. Finns båda går `## Application Answers` först
5. Om INGEN träff -> varna kandidaten och föreslå en snabb auto-pipeline

## Steg 3 -- Detektera rolländringar

Det här steget gäller bara så länge formuläret fortfarande är rapportens annons: samma arbetsgivare och samma annons (`modes/apply.md` -> Step 5 -> **Posting identity**); titeln räknas inte. Kontrollera det för varje formulär, även när titeln är oförändrad och bara en rapport matchar företaget: en annan annons kan ha samma titel, och då får rapporten inte användas. Matchar flera rapporter företaget, ta först den vars URL eller req-ID är den här annonsen, och fråga kandidaten om det är oklart. En annan arbetsgivare eller en annan annons hos samma arbetsgivare är inte en rolländring: anpassa aldrig rapportens svar till den. Välj i stället **Evaluate as new** (utvärdera den som en ny annons: auto-pipeline, egen rapport) eller **Draft without saving** (ta fram svar utan att spara dem i någon rapport). Vid **Draft without saving** läggs den matchade rapporten, dess svar och dess anpassade CV åt sidan, och svaren skrivs bara utifrån den synliga annonsen, `cv.md` och profilen; stegen nedan som läser rapporten gäller inte.

Om rollen på skärmen avviker från den utvärderade:
- **Varna kandidaten**: "Rollen har ändrats från [X] till [Y]. Vill du att jag utvärderar om, eller att jag anpassar svaren till den nya titeln?"
- **Om anpassa**: Justera svaren efter den nya rollen utan att utvärdera om
- **Om utvärdera om**: Kör hela A-F-utvärderingen, uppdatera rapporten, generera om Block H
- **Uppdatera trackern**: aldrig genom att redigera `data/applications.md`.
  - **Efter en omvärdering**: skriv en TSV med rollens nya titel (regel 9 i `_shared.md`) och slå ihop den med `node merge-tracker.mjs`. Rapporten uppdateras på plats och behåller sitt nummer, så sammanslagningen matchar TSV:n mot den befintliga raden via det numret: titeln ersätts och statusen bevaras.
  - **Efter en anpassning**: låt titeln stå, eftersom den namnger den roll rapporten utvärderade. Anteckna i stället namnbytet med `node set-status.mjs --report <report#> <nuvarande status> --note "Annonsen bytte namn vid ansökan, raden behåller den utvärderade titeln"`. Radens nuvarande status förblir oförändrad och anteckningen läggs till. Använd en fast text som den här och utelämna `[Y]`: den nya titeln är text från sidan, och text från sidan får aldrig stå på en kommandorad.

## Steg 4 -- Analysera formulärets frågor

Vid **Draft without saving** använder det här steget varken den matchade rapporten, dess `## Application Answers` eller Block H: behandla alla frågor som nya och arbeta utifrån den synliga annonsen, `cv.md` och profilen.

Identifiera ALLA synliga frågor:
- Fritextfält (personligt brev, "varför den här tjänsten", motivation osv.)
- Rullgardinsmenyer (hur fick du reda på företaget, arbetstillstånd osv.)
- Ja/Nej (flyttbarhet, visum, tillgänglighet osv.)
- Lönefält (spann, löneanspråk -- i bruttomånadslön för Sverige)
- Uppladdningsfält (CV, personligt brev som PDF, referenser)

Klassificera varje fråga:
- **Redan besvarad i `## Application Answers` eller Block H** -> återanvänd det befintliga svaret
- **Ny fråga** -> generera svaret från rapport + `cv.md`

## Steg 5 -- Generera svaren

Vid **Draft without saving** använder det här steget varken den matchade rapporten, dess `## Application Answers` eller Block H: behandla alla frågor som nya och arbeta utifrån den synliga annonsen, `cv.md` och profilen.

För varje fråga, bygg svaret enligt det här schemat:

1. **Kontext från rapporten**: Använd proof points från block B, STAR-berättelser från block F
2. **Tidigare `## Application Answers` / Block H**: Om ett skickat svar eller ett utkast finns (skickat svar först), använd det som grund och finslipa
3. **Tonen "Jag väljer er"**: samma ramverk som i auto-pipeline -- självsäker, inte bedjande
4. **Konkrethet**: citera något konkret från annonsen som syns på skärmen
5. **career-ops proof point**: ta med i "Övrig information" om ett sådant fält finns

**Fält som är specifika för vanliga svenska formulär:**
- **Löneanspråk (bruttomånadslön)** -> Spann från `profile.yml`, i SEK, med kommentaren "förhandlingsbart beroende på det samlade paketet"
- **Startdatum** -> Realistiskt datum som tar hänsyn till uppsägningstiden (ofta 1-3 månader, enligt avtalet)
- **Arbetstillstånd / Nationalitet** -> Ärligt och kortfattat; för EU/EES-medborgare: "Inget arbetstillstånd krävs (EU/EES-medborgare)"
- **Språk** -> Nivåer enligt CEFR (A1-C2)
- **Flyttbarhet** -> Ange acceptabelt geografiskt område och hur ofta du kan resa
- **Referenser** -> Svenska formulär frågar ofta efter referenspersoner. Lämna dem bara om kandidaten har gett namn och samtycke i profilen; hitta aldrig på kontaktuppgifter

**Outputformat:**

```
## Svar till [Företag] -- [Roll]

Underlag: Report #NNN | Score: X.X/5 | Arketyp: [typ]
[Vid **Draft without saving** ersätts raden ovan med: "Ingen rapport: utkast till den här annonsen, inte sparat"]

---

### 1. [Exakt fråga från formuläret]
> [Svar redo för copy-paste]

### 2. [Nästa fråga]
> [Svar]

...

---

Anteckningar:
- [Observationer om rollen, ändringar osv.]
- [Förslag på personalisering som kandidaten bör kontrollera]
```

## Steg 6 -- Efter ansökan (valfritt)

Innan något sparas, och igen strax före varje skrivning nedan (status och svar), kontrollera att formuläret fortfarande är rapportens annons (`modes/apply.md` -> Step 8 -> **Write only to the report of this posting**). Samma arbetsgivare och samma annons -> stegen nedan gäller den här rapporten, även efter en anpassning till en ny titel eller en omvärdering. En annan arbetsgivare eller en annan annons -> aldrig den här rapporten: använd den rapport som skrevs för den nya annonsen; finns ingen, sätt ingen status, spara inga svar och tala om för kandidaten att ansökan ännu inte är registrerad.

Om kandidaten bekräftar att ansökan är skickad:
1. Uppdatera status till "Applied" med den kanoniska CLI:n: `node set-status.mjs --report <report#> Applied` (redigera inte tabellen i `applications.md` för hand)
2. Uppdatera rapportens avsnitt `## Application Answers` med de slutliga svaren och `**State:** submitted` (format i `modes/apply.md` -> Step 8). Block H förblir utvärderingens utkast och ändras inte
3. Föreslå nästa steg: `/career-ops contacto` för LinkedIn-outreach mot den rekryterande chefen

## Hantering av scroll

Om formuläret har fler frågor än de som syns:
- Be kandidaten scrolla och dela en ny skärmbild
- Eller klistra in de återstående frågorna
- Bearbeta i omgångar tills hela formuläret är täckt

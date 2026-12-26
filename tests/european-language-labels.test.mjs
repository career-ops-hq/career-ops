// Labels printed in German, Spanish, French, Italian, Portuguese, Dutch,
// Swedish and Polish: employment type, workplace type, and the English
// location keywords ("Germany", "remote") a user writes in location_filter.
// The phrasings are written for this test from each language's usual job-board
// wording; they are not copied from live postings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEmploymentType, isEmploymentType } from '../providers/_employment-type.mjs';
import { normalizeWorkplaceType } from '../providers/_workplace-type.mjs';
import { buildLocationFilter, titleSignalsRemote } from '../scan.mjs';

test('employment type: full time in eight languages', () => {
  for (const v of ['Vollzeit', 'Tiempo completo', 'Jornada completa', 'Temps plein', 'Temps complet', 'Tempo pieno', 'Tempo integral', 'Voltijd', 'Heltid', 'Pełny etat', 'Fuldtid']) {
    assert.equal(normalizeEmploymentType(v), 'full_time', v);
  }
});

test('employment type: part time in eight languages', () => {
  for (const v of ['Teilzeit', 'Tiempo parcial', 'Media jornada', 'Temps partiel', 'Tempo parziale', 'Meio período', 'Deeltijd', 'Deltid', 'Niepełny etat']) {
    assert.equal(normalizeEmploymentType(v), 'part_time', v);
  }
});

test('employment type: internship, temporary and contract', () => {
  for (const v of ['Praktikum', 'Prácticas', 'Stage', 'Tirocinio', 'Estágio', 'Stagiair', 'Praktik', 'Staż']) {
    assert.equal(normalizeEmploymentType(v), 'internship', v);
  }
  for (const v of ['Befristet', 'Temporal', 'CDD', 'Intérim', 'Tempo determinato', 'Tijdelijk', 'Tidsbegränsad', 'Umowa na czas określony']) {
    assert.equal(normalizeEmploymentType(v), 'temporary', v);
  }
  for (const v of ['Freiberuflich', 'Autónomo', 'Indépendant', 'Libero professionista', 'ZZP', 'Frilans', 'B2B', 'Umowa zlecenie']) {
    assert.equal(normalizeEmploymentType(v), 'contract', v);
  }
});

test('employment type: an inflected temporary adjective still reads as temporary', () => {
  for (const v of [
    'Befristeter Vertrag', 'Befristete Stelle', 'befristetes Arbeitsverhältnis', 'Zeitlich begrenzte Stelle',
    'Contratos temporales', 'Missions temporaires', 'Saisonnière', 'Posizione temporanea', 'Contratti temporanei',
    'Temporária', 'Contratos temporários', 'Tijdelijke baan', 'Tillfälligt jobb', 'Midlertidige stillinger', 'Praca tymczasowe',
    'Tidsbegränsat arbete', 'Tidsbegränsade anställningar', 'Tidsbegrænset stilling', 'Tidsbegrenset stilling',
    'midlertidigt arbejde', 'pracy tymczasowej', 'umowa na prace sezonowa',
  ]) {
    assert.equal(normalizeEmploymentType(v), 'temporary', v);
  }
  for (const v of [
    'Unbefristete Stelle', 'Unbefristeter Vertrag', 'nicht befristete Stelle',
    'Ikke midlertidige stillinger', 'ikke en midlertidig stilling', 'inte ett tillfälligt jobb', 'inte en tidsbegränsad tjänst',
    'icke tidsbegränsade anställningar', 'Icke tidsbegränsad anställning', 'icke tillfälliga jobb',
    'ej tidsbegränsade anställningar', 'Ej tidsbegränsad anställning', 'ej en tidsbegränsad tjänst',
    'anställningar som inte är tidsbegränsade', 'contratos que no son temporales', 'contratto che non è temporaneo',
    'stillinger som ikke er midlertidige', 'praca, która nie jest tymczasowa',
  ]) {
    assert.equal(normalizeEmploymentType(v), undefined, v);
  }
});

test('employment type: a negation in one label does not reach the next', () => {
  assert.equal(normalizeEmploymentType(['ej', 'full_time']), 'full_time');
  assert.equal(normalizeEmploymentType(['inte', 'Tidsbegränsad']), 'temporary');
  assert.equal(normalizeEmploymentType(['Vollzeit', 'nicht befristet']), 'full_time');
  assert.equal(normalizeEmploymentType(['Vollzeit', 'befristet']), 'temporary');
});

test('employment type: priority and mixed labels follow the English rule', () => {
  assert.equal(normalizeEmploymentType('Vollzeit, befristet'), 'temporary');
  assert.equal(normalizeEmploymentType('Vollzeit oder Teilzeit'), 'part_time');
  assert.equal(normalizeEmploymentType(['Vollzeit', 'Praktikum']), 'internship');
  assert.equal(normalizeEmploymentType('Teilzeit / Freiberuflich'), 'contract');
});

test('employment type: a term of the contract is not a number of hours', () => {
  for (const v of ['Unbefristet', 'Festanstellung', 'Indefinido', 'CDI', 'Tempo indeterminato', 'Umowa o pracę', 'Tempo indeterminado', 'Alternance']) {
    assert.equal(normalizeEmploymentType(v), undefined, v);
  }
});

test('employment type: negations in the other languages do not count', () => {
  for (const v of ['nicht befristet', 'ohne Praktikum', 'sin prácticas', 'pas de stage', 'senza stage', 'geen stagiair', 'utan praktik', 'bez stażu', 'não estágio']) {
    assert.equal(normalizeEmploymentType(v), undefined, v);
  }
  assert.equal(normalizeEmploymentType('Vollzeit, kein Praktikum'), 'full_time');
});

test('employment type: config validation stays strict', () => {
  assert.equal(isEmploymentType('Vollzeit'), false);
  assert.equal(isEmploymentType('full_time'), true);
});

test('employment type: English labels read as before', () => {
  assert.equal(normalizeEmploymentType('Full-time Contract'), 'contract');
  assert.equal(normalizeEmploymentType('PartTime'), 'part_time');
  assert.equal(normalizeEmploymentType('Permanent'), undefined);
  assert.equal(normalizeEmploymentType('Non-Contract'), undefined);
});

test('workplace type: whole labels in eight languages', () => {
  for (const v of ['Homeoffice', 'Home-Office', 'Teletrabajo', 'Remoto', '100% Remoto', 'Télétravail', 'Travail à distance', 'Lavoro da remoto', 'Thuiswerk', 'Op afstand', 'Distansarbete', 'Praca zdalna', 'Trabalho remoto']) {
    assert.equal(normalizeWorkplaceType(v), 'remote', v);
  }
  for (const v of ['Hybride', 'Híbrido', 'Ibrido', 'Hybrydowa', 'Teilweise Homeoffice', 'Hybride werken', 'Hybridarbete']) {
    assert.equal(normalizeWorkplaceType(v), 'hybrid', v);
  }
  for (const v of ['Vor Ort', 'Presencial', 'Sur site', 'En présentiel', 'In sede', 'Op locatie', 'På plats', 'Praca stacjonarna', 'Presenza']) {
    assert.equal(normalizeWorkplaceType(v), 'onsite', v);
  }
});

test('workplace type: longer phrases and English near-misses stay undefined', () => {
  for (const v of ['Homeoffice nach Absprache', 'Remote - Worldwide', 'Büroausstattung', '', 'unspecified', 'Remoto parcial por semana']) {
    assert.equal(normalizeWorkplaceType(v), undefined, v);
  }
  assert.equal(normalizeWorkplaceType('On-Site'), 'onsite');
  assert.equal(normalizeWorkplaceType(' REMOTE '), 'remote');
  assert.equal(normalizeWorkplaceType(undefined), undefined);
});

test('location filter: an English country keyword admits the local spelling', () => {
  const accepts = buildLocationFilter({ allow: ['Germany', 'Austria', 'Spain'] });
  for (const loc of ['Deutschland', 'Berlin, Deutschland', 'Allemagne', 'Alemania', 'Österreich', 'Osterreich', 'España', 'Espana', 'Germany']) {
    assert.equal(accepts(loc, '', 'Engineer'), true, loc);
  }
  for (const loc of ['Frankreich', 'Italia', 'Polska']) {
    assert.equal(accepts(loc, '', 'Engineer'), false, loc);
  }
});

test('location filter: an English city keyword admits the local spelling and the reverse', () => {
  const english = buildLocationFilter({ allow: ['Munich', 'Cologne', 'Vienna', 'Zurich'] });
  for (const loc of ['München', 'Munchen', 'Köln', 'Koln', 'Wien', 'Zürich', 'Zurich']) {
    assert.equal(english(loc, '', 'Engineer'), true, loc);
  }
  const native = buildLocationFilter({ allow: ['München', 'Wien'] });
  for (const loc of ['Munich', 'Vienna', 'München, Bayern']) {
    assert.equal(native(loc, '', 'Engineer'), true, loc);
  }
  assert.equal(native('Hamburg', '', 'Engineer'), false);
});

test('location filter: block and block_hard match the local spelling too', () => {
  const accepts = buildLocationFilter({ block: ['Poland'], block_hard: ['Brazil'], always_allow: ['Remote'] });
  assert.equal(accepts('Polen', '', 'Engineer'), false);
  assert.equal(accepts('Warszawa, Polska', '', 'Engineer'), false);
  assert.equal(accepts('São Paulo, Brasil', '', 'Engineer'), false);
  assert.equal(accepts('Lisboa, Portugal', '', 'Engineer'), true);
});

test('location filter: the generic remote token reads the local words for remote', () => {
  const accepts = buildLocationFilter({ allow: ['Remote', 'Germany'] });
  for (const loc of ['Homeoffice', 'Home Office', 'Télétravail', 'Teletrabajo', 'Remoto', 'Thuiswerk', 'Praca zdalna', 'Remote - Deutschland', 'Allemagne (télétravail)']) {
    assert.equal(accepts(loc, '', 'Engineer'), true, loc);
  }
});

test('location filter: a US list still rejects a local-language place outside the US', () => {
  const accepts = buildLocationFilter({ always_allow: ['Chicago', 'Illinois', 'IL'], allow: ['Remote', 'Chicago', 'Illinois', 'IL'] });
  for (const loc of ['Remote - Deutschland', 'Allemagne (télétravail)', 'Homeoffice, Österreich', 'Remoto - España', 'Remote - Polska']) {
    assert.equal(accepts(loc, '', 'Analyst'), false, loc);
  }
  assert.equal(accepts('Remote - United States', '', 'Analyst'), true);
  assert.equal(accepts('Remote', '', 'Analyst'), true);
});

test('remote title fallback: reads the local words and their negations', () => {
  for (const t of ['Entwickler (m/w/d) - Homeoffice', 'Ingénieur Backend - Télétravail', 'Desarrollador Backend (Remoto)', 'Sviluppatore - Lavoro da remoto', 'Ontwikkelaar (Thuiswerk)', 'Programista (praca zdalna)', 'Entwickler Home-Office möglich', 'Dev - 100% à distance', 'Engineer (telecommuting)']) {
    assert.equal(titleSignalsRemote(t), true, t);
  }
  for (const t of ['Entwickler (nicht remote)', 'Ingeniero - No remoto', 'Entwickler (teilweise Homeoffice)', 'Dev, Hybride', 'Desarrollador sin teletrabajo', 'Homeofficeverwaltung Engineer', 'Remote Sensing Engineer', 'Engineer (not telecommuting)', 'Engineer (without telecommuting)']) {
    assert.equal(titleSignalsRemote(t), false, t);
  }
  assert.equal(titleSignalsRemote('Program Manager - Remote'), true);
  assert.equal(titleSignalsRemote('Non-Remote Program Manager'), false);
});

test('remote title fallback: a negation of something else does not cancel the local marker', () => {
  for (const t of [
    'Kundenberater (m/w/d) Homeoffice - ohne Vorkenntnisse',
    'Kundenberater ohne Vorkenntnisse - Homeoffice',
    'Sachbearbeiter (m/w/d) im Homeoffice, kein Schichtdienst',
    'Teleoperador/a - Teletrabajo - sin experiencia',
    'Conseiller client - Télétravail - sans diplôme',
    'Klantenservice medewerker - Thuiswerk - geen ervaring nodig',
    'Konsultant (praca zdalna) - bez doświadczenia',
    'Operatore call center da remoto - senza esperienza',
    'Atendente (teletrabalho) - sem experiência',
    'Kundtjänst (distansarbete) - utan erfarenhet',
    'Engineer (telecommuting) - no relocation',
    'Kundenberater ohne Homeofficepflicht - Homeoffice',
    'Entwickler (Homeoffice) - No-Code',
    'No-Code Entwickler (Homeoffice)',
    'Fundraiser (Homeoffice) - Non-Profit',
    'Berater - Homeoffice - No-Code-Plattformen',
    'No-Code Entwickler Homeoffice',
    'Non-Profit Berater Homeoffice',
    'Low-No Homeoffice',
    'No\u2011Code Entwickler Homeoffice',
    'Entwickler (Homeoffice) - No\u2011Code',
    // Past a dash, comma or closing bracket, a denial that goes on is about something else.
    'Engineer (telecommuting) - not available for C2C',
    'Engineer - telecommuting - not available for C2C',
    'Entwickler (Homeoffice) - nicht möglich für Quereinsteiger',
  ]) {
    assert.equal(titleSignalsRemote(t), true, t);
  }
  for (const t of [
    'Entwickler (kein Homeoffice)',
    'Entwickler - nicht im Homeoffice',
    'Agente - sin posibilidad de teletrabajo',
    'Entwickler - kein 100% Homeoffice',
    'Ingénieur - pas de télétravail',
    'Ingeniero - No es remoto',
    'Analista (não é remoto)',
    'Operatore - non da remoto',
    'Kundtjänst - inte på distans',
    'Ontwikkelaar - geen thuiswerk',
    'Programista - nie zdalnie',
    'Entwickler - Homeoffice: nicht möglich',
    'Desarrollador - Remoto: no',
    'Entwickler: Homeoffice: nicht möglich (m/w/d)',
    'Entwickler (m/w/d): Homeoffice: nicht möglich',
    'Desarrollador - Remoto: no | Madrid',
    'Entwickler (Non-Homeoffice)',
    'Entwickler (kein Homeoffice-Job)',
    'Entwickler (kein\u2011Homeoffice)',
    'Entwickler (Non\u2011Homeoffice)',
    'Homeoffice: nicht möglich für diese Stelle',
    'Homeoffice: nicht erlaubt',
    'Entwickler - Homeoffice: nicht vorgesehen',
    'Teletrabajo: no permitido',
    'Télétravail : non autorisé',
    'Operatore - Lavoro da remoto: non consentito',
    'Ontwikkelaar (Thuiswerk: niet toegestaan)',
    'Engineer - telecommuting: not available',
    // Each gender and number of the denied word.
    'Télétravail : non autorisés',
    'Teletrabajo: no permitidas',
    'Lavoro da remoto: non disponibili',
    'Teletrabalho: não disponíveis',
    'Distansarbete: inte tillgänglig',
    'Praca zdalna: nie dozwolona',
    'Praca zdalna: nie dostępna',
    // A denial that ends the clause still counts past a dash or bracket.
    'Entwickler (Homeoffice) - nicht möglich',
    'Homeoffice (nicht möglich)',
  ]) {
    assert.equal(titleSignalsRemote(t), false, t);
  }
});

test('remote title fallback: Spanish and Italian authorization can deny remote work', () => {
  for (const word of ['autorizado', 'autorizada', 'autorizados', 'autorizadas']) {
    assert.equal(titleSignalsRemote(`Teletrabajo: no ${word}`), false, word);
  }
  for (const word of ['autorizzato', 'autorizzata', 'autorizzati', 'autorizzate']) {
    assert.equal(titleSignalsRemote(`Lavoro da remoto: non ${word}`), false, word);
  }
  assert.equal(titleSignalsRemote('Teletrabajo: autorizado'), true);
  assert.equal(titleSignalsRemote('Lavoro da remoto: autorizzato'), true);
  assert.equal(titleSignalsRemote('Ingeniero (Teletrabajo) - no autorizado para firmar contratos'), true);
  assert.equal(titleSignalsRemote('Ingegnere (da remoto) - non autorizzato a firmare contratti'), true);
});

// tests/location-filter-iso2-country.test.mjs: "Pune, IN" is in India.
//
// A place can end in a two-letter country code: a country slot after a region
// ("Bengaluru, KA, IN", "Toronto, ON, CA") or a well-known city's own code
// ("Pune, IN"). location_filter names countries, and a country entry was read
// against three-letter codes only (#9525), so block: [India] let these
// postings through and allow: [Canada] dropped them. A US state code stays a
// state: "Indianapolis, IN" and "San Francisco, CA" are not India or Canada.
//
// Run:  node --test tests/location-filter-iso2-country.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationFilter } from '../scan.mjs';
import { placeCountryCodes } from '../providers/_country.mjs';

const PLACES = [
  ['Pune, IN', 'India'],
  ['Bengaluru, KA, IN', 'India'],
  ['Bengaluru, Karnataka, IN', 'India'],
  ['Bengaluru, Karnataka, IN, Remote', 'India'],
  ['Toronto, ON, CA', 'Canada'],
  ['Toronto, CA', 'Canada'],
  ['Toronto, ON, CA (Hybrid)', 'Canada'],
  ['Kitchener, ON, CA', 'Canada'],
  ['Chennai, TN, IN', 'India'],
  ['München, BY, DE', 'Deutschland'],
  ['Muenchen, Bavaria, DE', 'Germany'],
  ['Muenchen, DE', 'Germany'],
  ['Munchen, DE', 'Germany'],
  ['Cologne, DE', 'Germany'],
  ['Toronto, Ontario, CA', 'Canada'],
  ['Munchen, Bavaria, DE', 'Germany'],
  ['Cologne, North Rhine-Westphalia, DE', 'Germany'],
  ['Madrid, MD, ES', 'Spain'],
  ['Perth WA, AU', 'Australia'],
  ['Toronto, ON, CA - Austin, TX', 'Canada'],
  ['Chennai, TN, 600001, IN', 'India'],
  ['Chennai, TN, 600001 (Hybrid), IN', 'India'],
  ['Toronto, ON, M5V 2T6, CA', 'Canada'],
  // A city and its country code, with no region between them.
  ['Paris, FR', 'France'],
  ['Paris (Hybrid), FR', 'France'],
  ['Paris, FR, Remote', 'France'],
  ['Dublin, IE', 'Ireland'],
  ['Basel, CH', 'Switzerland'],
  ['Ghent, BE', 'Belgium'],
  ['London, UK', 'United Kingdom'],
  ['London, ENG, UK', 'United Kingdom'],
  ['Dallas, US', 'United States'],
  ['Vancouver, US', 'United States'],
  ['Amsterdam, NL', 'Netherlands'],
  // The countries that share a code with an Italian, Swiss or Brazilian region.
  ['Helsinki, FI', 'Finland'],
  ['Espoo, Uusimaa, FI', 'Finland'],
  ['Tbilisi, GE', 'Georgia'],
  ['Sofia, BG', 'Bulgaria'],
  ['Belgrade, RS', 'Serbia'],
  ['Vitoria, ES', 'Spain'],
  ['Bern, BE, CH', 'Switzerland'],
  ['Firenze, FI, IT', 'Italy'],
  ['Firenze, FI; Helsinki, FI', 'Finland'],
  // Another place beside the city: the code can be the country, so it stays one.
  ['Helsinki, FI, Firenze, FI', 'Finland'],
  ['Firenze, FI, Helsinki, FI', 'Finland'],
  ['Helsinki, Firenze, FI', 'Finland'],
  ['Bern, Ghent, BE', 'Belgium'],
  ['Fribourg, Lyon, FR', 'France'],
  ['Rue de Fribourg, FR', 'France'],
  ['Rue de Fribourg, Colmar, FR', 'France'],
  // A street that has the city's name in it is no region.
  ['Frosinone, Rue de Frosinone, FR', 'France'],
  ['Fribourg, Rue de Fribourg, FR', 'France'],
  ['Firenze, Toscana Street, FI', 'Finland'],
  ['Basel, Basel-Stadt Street, BS', 'Bahamas'],
  // The city or region of another country that has the same code is another place too.
  ['Frosinone, Fribourg, FR', 'France'],
  ['Fribourg, Frosinone, FR', 'France'],
  ['Firenze, Bahia, FI', 'Finland'],
  ['Bern, Toscana, BE', 'Belgium'],
  ['Salvador, Aargau, BA', 'Bosnia & Herzegovina'],
  ['Remote, FR', 'France'],
  ['Hybrid, UK', 'United Kingdom'],
  ['Austin, TX; Remote, FR', 'France'],
];

// The code is the region of another country, not the country it also names.
const REGION_PLACES = [
  ["St. John's, NL", 'Netherlands'],
  ['Saskatoon, SK', 'Slovakia'],
  ['Charlottetown, PE', 'Peru'],
  ['Adelaide, SA', 'Saudi Arabia'],
  ['Berlin, BE', 'Belgium'],
  ['München, BY', 'Belarus'],
  ['Muenchen, BY', 'Belarus'],
  ['Munich, BY', 'Belarus'],
  ['Remote, NL', 'Netherlands'],
  ['Remote, TN', 'Tunisia'],
  ['Australia - Remote, VC', 'St. Vincent & Grenadines'],
  ['Toronto, ON', 'Canada'],
  // An Italian province, a Swiss canton or a Brazilian state after its own city.
  ['Firenze, FI', 'Finland'],
  ['Florence, FI', 'Finland'],
  ['Firenze (Hybrid), FI', 'Finland'],
  ['Firenze, FI, Remote', 'Finland'],
  ['Remote - Firenze, FI', 'Finland'],
  ['50123 Firenze, FI', 'Finland'],
  ['Firenze, Toscana, FI', 'Finland'],
  ['Firenze, Toscana, 50123, FI', 'Finland'],
  ['Firenze, Provincia di Firenze, FI', 'Finland'],
  ['Firenze, Metropolitan City of Firenze, FI', 'Finland'],
  ['Pescara, Abruzzo Region, PE', 'Peru'],
  ['Genova, GE', 'Georgia'],
  ['Torino, TO', 'Tonga'],
  ['Bologna, BO', 'Bolivia'],
  ['Bergamo, BG', 'Bulgaria'],
  ["L'Aquila, AQ", 'Antarctica'],
  ['L\u2019Aquila, AQ', 'Antarctica'],
  ['Reggio nell\u2019Emilia, RE', 'R\u00e9union'],
  ['Parma, Emilia-Romagna, PR', 'Puerto Rico'],
  ['Pescara, Abruzzo, PE', 'Peru'],
  ['Salerno, Campania, SA', 'Saudi Arabia'],
  ['Salerno, 84121, SA', 'Saudi Arabia'],
  ['Nuoro, Sardegna, NU', 'Niue'],
  ['Recife, Pernambuco, PE', 'Peru'],
  ['Curitiba, Paran\u00e1, PR', 'Puerto Rico'],
  ['Gen\u00e8ve, Canton of Geneva, GE', 'Georgia'],
  ['Chur, Graub\u00fcnden, GR', 'Greece'],
  ['Bern, BE', 'Belgium'],
  ['Berne, BE', 'Belgium'],
  ['Genève, GE', 'Georgia'],
  ['Genève, Genève, GE', 'Georgia'],
  ['Geneva, GE', 'Georgia'],
  ['St. Gallen, SG', 'Singapore'],
  ['Sankt Gallen, SG', 'Singapore'],
  ['St.Gallen, SG', 'Singapore'],
  ['Saint-Gallen, SG', 'Singapore'],
  ['Fribourg, FR', 'France'],
  ['Luzern, LU', 'Luxembourg'],
  ['Liestal, Basel-Landschaft, BL', 'St. Barth\u00e9lemy'],
  ['Liestal, Baselland, BL', 'St. Barth\u00e9lemy'],
  ['Aarau, Kanton Aargau, AG', 'Antigua & Barbuda'],
  ['Basel, Basel-Stadt, BS', 'Bahamas'],
  ['Basel, Canton of Basel-Stadt, BS', 'Bahamas'],
  ['Basel, B\u00e2le-Ville, BS', 'Bahamas'],
  ['Appenzell, Appenzell Innerrhoden, AI', 'Anguilla'],
  ['Chur, Grigioni, GR', 'Greece'],
  ['St. Gallen, Saint-Gall, SG', 'Singapore'],
  ['Frauenfeld, Canton of Thurgau, TG', 'Togo'],
  ['Bozen, S\u00fcdtirol, BZ', 'Belize'],
  ['Bozen, Suedtirol, BZ', 'Belize'],
  ['Chur, Graubuenden, GR', 'Greece'],
  ['Bolzano, Trentino-Alto Adige, BZ', 'Belize'],
  ['CH-3011 Bern, BE', 'Belgium'],
  ['40010-000 Salvador, BA', 'Bosnia & Herzegovina'],
  ['Salvador, State of Bahia, BA', 'Bosnia & Herzegovina'],
  ['Salvador, BA', 'Bosnia & Herzegovina'],
  ['Salvador, Bahia, BA', 'Bosnia & Herzegovina'],
  ['Porto Alegre, RS', 'Serbia'],
  ['Belo Horizonte, MG', 'Madagascar'],
];

// Each of these names a US place, so a foreign country's entry leaves it alone.
const US_PLACES = [
  ['Indianapolis, IN', 'India'],
  ['Pune or Indianapolis, IN', 'India'],
  ['San Francisco, CA', 'Canada'],
  ['Ontario, CA', 'Canada'],
  ['Remote, Los Angeles, CA', 'Canada'],
  ['Downtown, Austin, TX', 'India'],
  ['Brooklyn, NY, NY', 'India'],
  ['Dublin, OH', 'India'],
  ['Atlanta, GA', 'Georgia'],
  // US boards list places with commas, so a third part does not make the last
  // code a country: it needs a non-US region code or a known city before it.
  ['Seattle, WA, San Francisco, CA', 'Canada'],
  ['Mountain View, Sunnyvale, CA', 'Canada'],
  ['Austin, TX - San Francisco, CA', 'Canada'],
  ['Remote - New York, NY, Los Angeles, CA', 'Canada'],
  ['Chicago, Cook County, IL', 'Israel'],
  ['Hybrid - Denver, Boulder, CO', 'Colombia'],
  ['Indianapolis, Carmel, IN', 'India'],
  ['indianapolis, carmel, in', 'India'],
  ['Wilmington, New Castle, DE', 'Germany'],
  // A known foreign city in an earlier US address is not the slot's city.
  ['Vancouver, WA, San Francisco, CA', 'Canada'],
  ['Vancouver, WA - San Francisco, CA', 'Canada'],
  // Nor is a city right before its own US state, with or without a ZIP code.
  ['Vancouver, WA, CA', 'Canada'],
  ['Vancouver, WA, 98660, CA', 'Canada'],
  ['Vancouver, Washington, CA', 'Canada'],
  ['Vancouver, WA, 98660 (Hybrid), CA', 'Canada'],
  // DC, US and SF before the code are US too, not a foreign region.
  ['Remote - NY, DC, CA', 'Canada'],
  ['Remote (TX, DC, DE)', 'Germany'],
  ['Washington, DC, IN', 'India'],
  ['Sunnyvale, US, CA', 'Canada'],
  ['San Francisco, SF, CA', 'Canada'],
  ['Remote: TX, TN, IN', 'India'],
];

test('placeCountryCodes: the country a place ends in, never a US state', () => {
  assert.deepEqual(placeCountryCodes('Pune, IN'), ['IN']);
  assert.deepEqual(placeCountryCodes('Bengaluru, KA, IN'), ['IN']);
  assert.deepEqual(placeCountryCodes('Toronto, ON, CA · Austin, TX'), ['CA']);
  assert.deepEqual(placeCountryCodes('Ottawa, ON, CAN'), ['CA']);
  assert.deepEqual(placeCountryCodes('Austin TX, US'), ['US']);
  assert.deepEqual(placeCountryCodes('Remote, US'), [], 'left to the bare US label rule in scan.mjs');
  for (const [place] of US_PLACES) assert.deepEqual(placeCountryCodes(place), [], place);
  for (const none of ['', 'Remote', null, undefined, 42]) assert.deepEqual(placeCountryCodes(none), [], String(none));
});

test('a region code of one country is not the country that shares it', () => {
  for (const [place, country] of REGION_PLACES) {
    assert.deepEqual(placeCountryCodes(place), [], place);
    assert.equal(buildLocationFilter({ block: [country] })(place, undefined, 'Engineer'), true, `block ${country}: ${place}`);
  }
});

// Every code of REGION_SEATS, with its city.
test('every Italian, Swiss and Brazilian region code after its own city names no country', () => {
  const seats = `Agrigento AG|Aosta AO|L'Aquila AQ|Asti AT|Bari BA|Bergamo BG|Biella BI|Belluno BL|Benevento BN|Bologna BO
|Brindisi BR|Brescia BS|Barletta BT|Bolzano BZ|Chieti CH|Caltanissetta CL|Cuneo CN|Cremona CR|Catanzaro CZ|Firenze FI|Fermo FM
|Frosinone FR|Genova GE|Grosseto GR|Imperia IM|Isernia IS|Crotone KR|Lecco LC|Livorno LI|Latina LT|Lucca LU|Macerata MC
|Napoli NA|Novara NO|Nuoro NU|Pescara PE|Perugia PG|Pordenone PN|Parma PR|Pistoia PT|Reggio Emilia RE|Rovigo RO|Salerno SA
|Siena SI|Sondrio SO|Siracusa SR|Sassari SS|Savona SV|Torino TO|Terni TR|Treviso TV|Vercelli VC|Venezia VE|Vicenza VI
|Aarau AG|Appenzell AI|Bern BE|Liestal BL|Basel BS|Fribourg FR|Gen\u00e8ve GE|Glarus GL|Chur GR|Luzern LU|St. Gallen SG
|Schaffhausen SH|Solothurn SO|Schwyz SZ|Frauenfeld TG
|Manaus AM|Salvador BA|Belo Horizonte MG|Recife PE|Curitiba PR|Porto Velho RO|Porto Alegre RS|Aracaju SE|Palmas TO`;
  for (const seat of seats.split('|')) {
    const [, city, code] = /^(.+) ([A-Z]{2})$/.exec(seat.trim());
    for (const place of [`${city}, ${code}`, `${city}, ${city}, ${code}`, `${city}, ${code} (Hybrid)`]) {
      assert.deepEqual(placeCountryCodes(place), [], place);
    }
    // The same code after a city of no region here is still the country, where one is read at all.
    assert.deepEqual(placeCountryCodes(`Elsewhere, Region, ${code}`), [code], code);
  }
});

test('a Swiss canton code after its city in French, Italian or Romansh names no country', () => {
  const cities = {
    AI: ['Appenzello'], BE: ['Berne', 'Berna'], BS: ['Bâle', 'Basilea'], FR: ['Fribourg', 'Friburgo'],
    GE: ['Genf', 'Ginevra'], GL: ['Glaris', 'Glarona'], GR: ['Coire', 'Coira', 'Cuira'], LU: ['Lucerne', 'Lucerna'],
    SG: ['Saint-Gall', 'St-Gall', 'St. Gall', 'San Gallo'], SH: ['Schaffhouse', 'Sciaffusa'],
    SO: ['Soleure', 'Soletta'], SZ: ['Schwytz', 'Svitto'],
  };
  for (const [code, names] of Object.entries(cities)) {
    for (const name of names) {
      for (const place of [`${name}, ${code}`, `${name}, Canton ${name}, ${code}`, `${name}, ${code} (Hybrid)`]) {
        assert.deepEqual(placeCountryCodes(place), [], place);
      }
    }
  }
  // The country's name as the filter reads it, which for SH can differ between Node versions.
  const nameOf = new Intl.DisplayNames(['en'], { type: 'region' });
  for (const [place, code, abroad] of [['Saint-Gall, SG', 'SG', 'Jurong, SG'], ['Coire, Grisons, GR', 'GR', 'Athens, GR'],
    ['Schaffhouse, SH', 'SH', 'Jamestown, SH'], ['Soletta, SO', 'SO', 'Mogadishu, SO']]) {
    const country = nameOf.of(code);
    assert.equal(buildLocationFilter({ allow: [country] })(abroad, undefined, 'Engineer'), true, `allow ${country}: ${abroad}`);
    assert.equal(buildLocationFilter({ block: [country] })(place, undefined, 'Engineer'), true, `block ${country}: ${place}`);
    assert.equal(buildLocationFilter({ allow: [country] })(place, undefined, 'Engineer'), false, `allow ${country}: ${place}`);
  }
  // Another city, another canton's code or a second place beside it keeps the country.
  for (const [place, code] of [['Jurong, SG', 'SG'], ['Athens, GR', 'GR'], ['Jamestown, SH', 'SH'], ['Mogadishu, SO', 'SO'],
    ['Saint-Gall, GR', 'GR'], ['Coire, Athens, GR', 'GR']]) {
    assert.deepEqual(placeCountryCodes(place), [code], place);
  }
});

test('allow, always_allow and block by country name read the two-letter code', () => {
  for (const [place, country] of PLACES) {
    assert.equal(buildLocationFilter({ allow: [country] })(place, undefined, 'Engineer'), true, `allow ${place}`);
    assert.equal(buildLocationFilter({ block: [country] })(place, undefined, 'Engineer'), false, `block ${place}`);
    assert.equal(buildLocationFilter({ allow: ['Remote'], always_allow: [country] })(place, undefined, 'Engineer'), true, `always_allow ${place}`);
  }
});

test('a US state code is not the country that shares it', () => {
  for (const [place, country] of US_PLACES) {
    assert.equal(buildLocationFilter({ block: [country] })(place, undefined, 'Engineer'), true, `block ${country}: ${place}`);
    assert.equal(buildLocationFilter({ allow: [country] })(place, undefined, 'Engineer'), false, `allow ${country}: ${place}`);
  }
  const us = buildLocationFilter({ always_allow: ['United States'], block: ['India', 'Canada'] });
  for (const place of ['Indianapolis, IN', 'San Francisco, CA', 'Austin TX, US', 'Seattle, WA, San Francisco, CA', 'Indianapolis, Carmel, IN']) {
    assert.equal(us(place, undefined, 'Engineer'), true, place);
  }
  for (const place of ['Pune, IN', 'Bengaluru, KA, IN', 'Toronto, ON, CA']) {
    assert.equal(us(place, undefined, 'Engineer'), false, place);
  }
});

test('one blocked place among several is read as before', () => {
  // A blocked country anywhere in the list rejects it, as a blocked name does.
  assert.equal(buildLocationFilter({ block: ['India'] })('Austin, TX; Pune, IN', undefined, 'Engineer'), false);
  assert.equal(buildLocationFilter({ block: ['India'] })('Austin, TX; Pune, India', undefined, 'Engineer'), false);
  // always_allow still wins over block.
  assert.equal(buildLocationFilter({ always_allow: ['Austin'], block: ['India'] })('Austin, TX; Pune, IN', undefined, 'Engineer'), true);
});

test('a list that names the code itself keeps matching it', () => {
  assert.equal(buildLocationFilter({ block: ['IN'] })('Pune, IN', undefined, 'Engineer'), false);
  assert.equal(buildLocationFilter({ allow: ['exact:Pune, IN'] })('Pune, IN', undefined, 'Engineer'), true);
});

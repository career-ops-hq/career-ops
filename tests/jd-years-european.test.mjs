// tests/jd-years-european.test.mjs — the years a JD asks for, in French, German
// and Spanish.
//
// "Au moins 5 ans d'expérience" states the same bar as "at least 5 years of
// experience", and the parser returned "none stated" for it. A wrong drop hides a
// real job, so everything that is not clearly the candidate's bar has to stay unread.
// Run: node --test tests/jd-years-european.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyYears, parseYearsRequirement } from '../jd-years.mjs';

const STATED = [
  ["Vous justifiez d'au moins 5 ans d'expérience en développement.", '5+'],
  ["5 ans d'expérience minimum", '5+'],
  ['Expérience de 3 à 5 ans sur un poste similaire', '3-5'],
  ["2 ans à 5 ans d'expérience", '2-5'],
  ["Entre 3 et 5 ans d'expérience professionnelle", '3-5'],
  ["Minimum 3 années d'expérience professionnelle", '3+'],
  ["Avec cinq ans d'expérience, vous êtes autonome.", '5+'],
  ['Expérience : 5 ans', '5+'],
  ["5+ ans d’expérience", '5+'],
  ["5 ans d'expérience minimum, anglais souhaité", '5+'],
  ["Profil recherché :\n- 4 ans d'expérience", '4+'],
  ["5 ans d'expérience dont 2 ans en management", '5+'],
  ['Mindestens 5 Jahre Berufserfahrung', '5+'],
  ['3-5 Jahre Erfahrung in der Softwareentwicklung', '3-5'],
  ['Mindestens dreijährige Berufserfahrung', '3+'],
  ['3-jährige einschlägige Berufserfahrung', '3+'],
  ['Berufserfahrung von mindestens 3 Jahren', '3+'],
  ['Sie verfügen über zwei bis vier Jahre Praxiserfahrung.', '2-4'],
  ['Ihr Profil:\n- 5 Jahre Berufserfahrung', '5+'],
  ['Al menos 5 años de experiencia', '5+'],
  ['Experiencia mínima de 3 años', '3+'],
  ['Mínimo 2 años de experiencia en ventas', '2+'],
  ['De 3 a 5 años de experiencia', '3-5'],
  ['Requisitos:\n- Tres años de experiencia', '3+'],
  ['+2 años de experiencia en roles de HR', '2+'],
  ['Experiencia previa (al menos 2 años), preferiblemente en un departamento legal', '2+'],
  ['Bac +5 et 3 ans d\'expérience', '3+'],
  ["Dix-huit ans d'expérience", '18+'],
  ['5 Jahre Berufserfahrung sind erforderlich.', '5+'],
  ["5 ans d'expérience, diplôme non exigé", '5+'],
  ["Vous avez 5 ans d'expérience", '5+'],
  ["5 ans d'expérience requis mais diplôme non exigé", '5+'],
  ['5 Jahre Berufserfahrung erforderlich und Abschluss nicht erforderlich', '5+'],
  ["5 ans d'expérience requis et diplômes non exigés", '5+'],
  ["5 ans d'expérience requis et diplômes ne sont pas exigés.", '5+'],
  ["5 ans d'expérience avec un master", '5+'],
  ["5 ans d'expérience et 2 ans d'études requis", '5+'],
  ["5 ans d'expérience exigés, débutants non acceptés", '5+'],
  ['5 Jahre Berufserfahrung, keine Berufseinsteiger', '5+'],
  ["5 ans d'expérience avec un diplôme universitaire", '5+'],
  ['5 Jahre Berufserfahrung mit einem Hochschulabschluss', '5+'],
  ["Profil recherché :\n- Qualifications en finance souhaitées\n- 5 ans d'expérience obligatoires", '5+'],
  ["Profil recherché :\n- Anglais souhaité\n- 5 ans d'expérience", '5+'],
  ["5 ans d'expérience obligatoires\nFormation :\nLicence\nOu diplôme équivalent", '5+'],
  ["Treize ans d'expérience.", '13+'], ["Seize ans d'expérience", '16+'], ["Vingt ans d'expérience", '20+'],
  ['Elf Jahre Berufserfahrung.', '11+'], ['Zwanzig Jahre Berufserfahrung', '20+'],
  ['Trece años de experiencia.', '13+'], ['Dieciséis años de experiencia', '16+'],
  ["Notre équipe recherche un comptable avec 5 ans d'expérience", '5+'],
  ["Pour rejoindre l'équipe, vous avez 5 ans d'expérience", '5+'],
  ["Management d'équipe : minimum 5 ans d'expérience", '5+'],
  ['Wir suchen Bewerber mit 5 Jahren Berufserfahrung', '5+'],
];
for (const [text, display] of STATED) {
  test(`stated: ${JSON.stringify(text)}`, () => {
    const read = parseYearsRequirement(text);
    assert.equal(read.status, 'stated');
    assert.equal(read.display, display);
    assert.equal(read.confident, true);
  });
}

const NOT_READ = [
  "Notre entreprise a 15 ans d'expérience", "Fort de 15 ans d'expérience, Acme est leader.", "Avec plus de 15 ans d'expérience, Acme accompagne ses clients.",
  "Acme possède 12 ans d'expérience", 'CDD de 2 ans', 'CDD de 2 ans, première expérience souhaitée', "Une équipe d'experts avec 10 ans d'expérience",
  "Jusqu'à 5 ans d'expérience", "Moins de 3 ans d'expérience", "Diplôme ou 5 ans d'expérience", 'Formation de 3 ans avec expérience en entreprise',
  "5 ans d'expérience maximum", "5 ans d'expérience professionnelle maximum", '5 Jahre Berufserfahrung maximal', '5 años de experiencia como máximo',
  '5 Jahre Berufserfahrung sind nicht erforderlich.', '5 Jahre Berufserfahrung, aber nicht zwingend erforderlich', "5 ans d'expérience ne sont pas exigés", '5 años de experiencia no son necesarios',
  "Vous rejoignez une équipe d'experts avec 10 ans d'expérience.", "Vous rejoignez une entreprise qui a 15 ans d'expérience.", 'Sie arbeiten in einem Team mit 10 Jahren Erfahrung.',
  "Avec 15 ans d'expérience, nous vous accompagnons.", "Avec 15 ans d'expérience, Acme vous accompagne.", 'Mit 15 Jahren Erfahrung bieten wir Ihnen Sicherheit.',
  "Soixante-seize ans d'expérience à votre service.", "Soixante-dix-sept ans d'expérience", "Quatre-vingt ans d'expérience", 'Setenta y seis años de experiencia',
  '5 Jahre Berufserfahrung und ein Abschluss sind nicht erforderlich.', 'Mindestens 5 Jahre Berufserfahrung und ein Abschluss sind nicht erforderlich.', "5 ans d'expérience et un diplôme ne sont pas exigés",
  "Vingt et un ans d'expérience", "Vingt ans et une expérience solide", 'Veintidós años de experiencia', 'Einundzwanzig Jahre Berufserfahrung',
  'Une expérience acquise au cours des 5 années précédentes est requise.', "5 ans d'expérience souhaités mais non exigés",
  "Vingt-cinq ans d'expérience", 'Treinta y cinco años de experiencia',
  "6 mois à 1 an d'expérience", "Bac +5 ans d'expérience",
  'Seit über 15 Jahren entwickeln wir Software', 'Mit 15 Jahren Erfahrung ist Acme Marktführer.', 'Wir haben 15 Jahre Erfahrung', 'Unser Team hat 12 Jahre Erfahrung',
  'Dreijährige Ausbildung und Erfahrung im Verkauf', 'Befristet auf 2 Jahre, Berufserfahrung von Vorteil', 'Studium oder 5 Jahre Berufserfahrung', 'Bis zu 3 Jahre Berufserfahrung',
  'Con 15 años de experiencia, somos líderes.', 'Contrato de 2 años', 'Nuestra empresa tiene 15 años de experiencia', 'Título universitario o 5 años de experiencia', 'Hasta 3 años de experiencia',
];
for (const text of NOT_READ) {
  test(`no bar: ${JSON.stringify(text)}`, () => assert.equal(parseYearsRequirement(text).status, 'none'));
}

const PREFERRED = [
  ["Idéalement 5 ans d'expérience", 'pref 5+'], ["5 ans d'expérience souhaités", 'pref 5+'], ["5 ans d'expérience, ce serait un plus", 'pref 5+'],
  ["Les atouts :\n- 5 ans d'expérience", 'pref 5+'], ["Atouts :\n- Compétences en communication\n- 5 ans d'expérience", 'pref 5+'],
  ['Idealerweise 3 Jahre Berufserfahrung', 'pref 3+'], ['3 Jahre Berufserfahrung, von Vorteil', 'pref 3+'], ['Wünschenswert:\n- 3 Jahre Berufserfahrung', 'pref 3+'],
  ['Deseable 3 años de experiencia', 'pref 3+'], ['Se valorará:\n- 3 años de experiencia', 'pref 3+'],
];
for (const [text, display] of PREFERRED) {
  test(`preferred: ${JSON.stringify(text)}`, () => assert.equal(parseYearsRequirement(text).display, display));
}

test('a bar with another way in is shown but never drops', () => {
  for (const text of ["5 ans d'expérience ou débutants acceptés, permis non obligatoire.", "Débutant accepté ou 5 ans d'expérience", "5 ans d'expérience ou diplôme équivalent", '5 Jahre Berufserfahrung oder eine vergleichbare Qualifikation', 'Berufseinsteiger oder 5 Jahre Berufserfahrung', '5 años de experiencia o formación equivalente',
    '5 Jahre Berufserfahrung anstelle eines Abschlusses', "5 ans d'expérience à défaut de diplôme", '5 años de experiencia en lugar de un título']) {
    assert.notEqual(classifyYears(parseYearsRequirement(text), { years: 1, stretchYears: 0 }), 'out', text);
  }
});

test('the profile of the company is no requirement section', () => {
  for (const text of ["Profil de l'entreprise :\n15 ans d'expérience dans le secteur.", 'Perfil de la empresa:\n15 años de experiencia en el sector.']) {
    assert.notEqual(classifyYears(parseYearsRequirement(text), { years: 3, stretchYears: 0 }), 'out', text);
  }
});

test('a degree stands in for the bar of its own clause, whatever an earlier one says', () => {
  const read = parseYearsRequirement("2 ans d'expérience en Python souhaités, diplôme ou 5 ans d'expérience professionnelle requis.");
  assert.notEqual(classifyYears(read, { years: 3, stretchYears: 0 }), 'out');
});

test('a figure tied to one skill is not the overall bar', () => {
  for (const text of ["5 ans d'expérience avec Master Data Management", '5 Jahre Erfahrung mit Master Data Management', "3 ans d'expérience avec Kubernetes", '3 Jahre Erfahrung mit Kubernetes', '3 años de experiencia con Kubernetes']) {
    assert.equal(parseYearsRequirement(text).status, 'skill-only', text);
  }
});

test('a section the parser does not know shows its bar but never drops', () => {
  const read = parseYearsRequirement("Missions :\n- 5 ans d'expérience");
  assert.equal(read.display, '5+');
  assert.equal(read.confident, false);
});

test('a clear bar out of reach is out', () => {
  assert.equal(classifyYears(parseYearsRequirement('Mindestens 8 Jahre Berufserfahrung'), { years: 2, stretchYears: 1 }), 'out');
});

test('"Qualifications souhaitées" is a preferred heading', () => {
  const read = parseYearsRequirement("Qualifications souhaitées :\n- 5 ans d'expérience");
  assert.equal(read.status, 'preferred-only', JSON.stringify(read));
  assert.equal(read.display, 'pref 5+');
});

test('an alternative on the next line keeps the bar from dropping a job', () => {
  for (const text of ["5 ans d'expérience\nOu diplôme équivalent", '5 Jahre Berufserfahrung\noder ein gleichwertiger Abschluss', '5 años de experiencia\nO título equivalente']) {
    const read = parseYearsRequirement(text);
    assert.equal(read.confident, false, text);
    assert.equal(read.display, '5+ or equivalent', text);
  }
  assert.equal(parseYearsRequirement("5 ans d'expérience\nAnglais courant").confident, true);
});

test('one endless word after "ou" stays fast', () => {
  const started = performance.now();
  parseYearsRequirement(`Ou ${'x'.repeat(50000)} founded`);
  assert.ok(performance.now() - started < 1500);
});

test('the years of a company named in the sentence are not the bar', () => {
  for (const text of [
    "Vous rejoignez Acme qui possède 12 ans d'expérience.",
    "Vous rejoindrez Acme Conseil, qui a plus de 12 ans d'expérience.",
    "Acme possède 12 ans d'expérience et vous accompagne.",
    'Sie arbeiten bei Acme, das 12 Jahre Erfahrung hat.',
  ]) assert.equal(parseYearsRequirement(text).status, 'none', text);
  for (const text of [
    "Vous rejoignez Acme et possédez 5 ans d'expérience.",
    "Nous recherchons un Développeur qui possède 5 ans d'expérience.",
    "Candidat possède 5 ans d'expérience.",
  ]) assert.equal(parseYearsRequirement(text).display, '5+', text);
});

test('only a refusal closes the beginner route', () => {
  for (const text of [
    "5 ans d'expérience ou débutants non-francophones acceptés.",
    "5 ans d'expérience ou débutants non francophones acceptés.",
    '5 Jahre Berufserfahrung oder motivierte Berufseinsteiger.',
  ]) assert.equal(parseYearsRequirement(text).display, '5+ or equivalent', text);
  for (const text of [
    "5 ans d'expérience, débutants non acceptés.",
    "5 ans d'expérience, débutants sont non acceptés.",
    "5 ans d'expérience, les débutants ne sont pas acceptés.",
    '5 Jahre Berufserfahrung, keine motivierten Berufseinsteiger.',
  ]) assert.equal(parseYearsRequirement(text).display, '5+', text);
});

test('a bare Master is a degree, Master Data Management a skill', () => {
  const routes = parseYearsRequirement('8 Jahre Berufserfahrung mit Bachelorabschluss / 3 Jahre Berufserfahrung mit Master in Informatik');
  assert.notEqual(classifyYears(routes, { years: 3, stretchYears: 0 }), 'out', JSON.stringify(routes));
  const skill = parseYearsRequirement('5 Jahre Berufserfahrung mit Master Data Management');
  assert.notEqual(classifyYears(skill, { years: 1, stretchYears: 0 }), 'out', JSON.stringify(skill));
});

test('years the reader does not need are no bar', () => {
  for (const text of [
    'Du brauchst keine 8 Jahre Berufserfahrung.',
    'Sie benötigen keine 8 Jahre Berufserfahrung.',
    "Vous n'avez pas besoin de 8 ans d'expérience.",
    "Vous n’avez pas besoin d’avoir 8 ans d’expérience.",
    'No necesitas 8 años de experiencia.',
    'No necesitas tener 8 años de experiencia.',
  ]) assert.equal(parseYearsRequirement(text).status, 'none', text);
  for (const text of [
    'Du brauchst 8 Jahre Berufserfahrung.',
    'Sie benötigen keine Zertifikate, aber 8 Jahre Berufserfahrung.',
    "Vous avez besoin de 8 ans d'expérience.",
    'Necesitas 8 años de experiencia.',
  ]) assert.equal(parseYearsRequirement(text).display, '8+', text);
});

test('a German compound degree before "oder" is another way in', () => {
  for (const text of [
    'Bachelorabschluss oder 5 Jahre Berufserfahrung.',
    'Abgeschlossenes Hochschulstudium oder mindestens 5 Jahre Berufserfahrung.',
    'Masterabschluss oder 5 Jahre Berufserfahrung.',
  ]) assert.notEqual(classifyYears(parseYearsRequirement(text), { years: 1, stretchYears: 0 }), 'out', text);
  assert.equal(parseYearsRequirement('Mindestens 5 Jahre Berufserfahrung oder Hochschulabschluss.').display, '5+ or equivalent');
  assert.equal(parseYearsRequirement('Hochschulabschluss und 5 Jahre Berufserfahrung.').display, '5+');
});

test('beginners accepted right after the bar are another way in', () => {
  for (const text of [
    "Vous avez au moins 5 ans d'expérience. Débutants acceptés.",
    "5 ans d'expérience\nDébutants acceptés",
    "5 ans d'expérience. Les débutants sont les bienvenus.",
    '5 años de experiencia. Se aceptan principiantes.',
    '5 Jahre Berufserfahrung. Berufseinsteiger sind willkommen.',
  ]) assert.equal(parseYearsRequirement(text).display, '5+ or equivalent', text);
  for (const text of [
    "5 ans d'expérience. Débutants non acceptés.",
    "5 ans d'expérience. Les débutants ne sont pas acceptés.",
    "5 ans d'expérience. Débutants s'abstenir.",
    '5 años de experiencia. No se aceptan principiantes.',
    '5 Jahre Berufserfahrung. Keine Berufseinsteiger.',
    '5 Jahre Berufserfahrung. Berufseinsteiger sind nicht willkommen.',
    "5 ans d'expérience. Vous savez encadrer des débutants.",
    "5 ans d'expérience. Anglais courant. Débutants acceptés en anglais.",
    '5 años de experiencia. Se aceptan principiantes en inglés.',
  ]) assert.equal(parseYearsRequirement(text).display, '5+', text);
});

test('the candidate as the subject is no company name', () => {
  for (const text of [
    'Der Bewerber hat 5 Jahre Berufserfahrung.',
    'Die Bewerberin hat 5 Jahre Berufserfahrung.',
    'Der Kandidat hat 5 Jahre Berufserfahrung.',
    'Du besitzt 5 Jahre Berufserfahrung.',
  ]) assert.equal(parseYearsRequirement(text).display, '5+', text);
  for (const text of [
    "Acme possède 12 ans d'expérience et vous accompagne.",
    'Ericsson hat 12 Jahre Erfahrung und begleitet Sie.',
    'Die Acme hat 12 Jahre Erfahrung und begleitet Sie.',
  ]) assert.equal(parseYearsRequirement(text).status, 'none', text);
});

test('training named after the bar is another way in', () => {
  for (const text of [
    "5 ans d'expérience ou formation supérieure.",
    "5 ans d'expérience ou études supérieures.",
    '5 años de experiencia o formación superior.',
    '5 años de experiencia o estudios superiores.',
  ]) assert.equal(parseYearsRequirement(text).display, '5+ or equivalent', text);
  // A place or a trade is no training of the reader's.
  for (const text of [
    "5 ans d'expérience et formation supérieure.",
    "5 ans d'expérience en cabinet ou bureau d'études.",
    "5 ans d'expérience en entreprise ou centre de formation.",
    "5 ans d'expérience ou plus, formation continue assurée.",
  ]) assert.equal(parseYearsRequirement(text).display, '5+', text);
});

test('a preferred heading that welcomes beginners stays a heading', () => {
  const read = parseYearsRequirement('Wünschenswert: Berufseinsteiger sind willkommen\n5 Jahre Berufserfahrung.');
  assert.equal(read.display, 'pref 5+');
});

test('education offered in place of experience counts after a comma too', () => {
  for (const text of [
    "5 ans d'expérience ou à défaut, formation supérieure.",
    '5 años de experiencia o en su defecto, formación superior.',
  ]) assert.equal(parseYearsRequirement(text).display, '5+ or equivalent', text);
});

test('beginners are welcomed after a hyphenated word', () => {
  for (const text of [
    '5 Jahre Berufserfahrung. Auch Quer- und Berufseinsteiger sind willkommen.',
    '5 Jahre Berufserfahrung. Quer- und Berufseinsteiger willkommen.',
  ]) assert.equal(parseYearsRequirement(text).display, '5+ or equivalent', text);
});

test("the employer's own years are no bar, also when it says it is hiring", () => {
  for (const text of [
    "Fort de ses 15 ans d'expérience, notre cabinet recherche un comptable.",
    "Forte d'une expérience de 15 ans, notre agence recrute un comptable.",
    "Notre client, qui a 15 ans d'expérience, recherche un comptable.",
    "Notre client a 15 ans d'expérience et recherche un comptable.",
    "Acme, forte de 15 ans d'expérience, recherche son futur comptable.",
    "Vous rejoignez Acme, forte de 15 ans d'expérience.",
    "Notre société, riche de 15 ans d'expérience, vous accompagne.",
  ]) assert.equal(parseYearsRequirement(text).display, 'none stated', text);
  for (const text of [
    "Notre équipe recherche un comptable avec 5 ans d'expérience.",
    "Notre client recherche un comptable qui a 5 ans d'expérience.",
    "Fort de 5 ans d'expérience, vous êtes autonome.",
    "Fort de vos 5 ans d'expérience, vous rejoignez notre cabinet.",
    "Vous êtes fort de 5 ans d'expérience.",
    "Nous recherchons un comptable, fort de 5 ans d'expérience.",
    "Développeur, fort de 5 ans d'expérience, vous maîtrisez Java.",
  ]) assert.equal(parseYearsRequirement(text).display, '5+', text);
});

test('a job title is no company name, and the people being hired are no staff', () => {
  for (const text of [
    "Ingénieur, fort de 5 ans d'expérience, votre rôle sera de développer nos produits.",
    "Développeur, fort de 5 ans d'expérience, votre mission sera de coder.",
    "Comptable, fort de 5 ans d'expérience minimum.",
    "Nous recherchons des ingénieurs, forts de 5 ans d'expérience.",
    "Nous recherchons des ingénieurs en informatique, forts de 5 ans d'expérience.",
    "Nous recherchons aussi deux ingénieurs avec 5 ans d'expérience.",
    'Wir suchen Experten mit 5 Jahren Berufserfahrung.',
  ]) assert.equal(parseYearsRequirement(text).display, '5+', text);
  for (const text of [
    "Nos ingénieurs, forts de 15 ans d'expérience, recherchent un comptable.",
    "Vous rejoignez nos ingénieurs, forts de 15 ans d'expérience.",
    "Nous recherchons des ingénieurs pour notre équipe, forte de 15 ans d'expérience.",
    "Nous recherchons des ingénieurs pour travailler avec nos experts ayant 15 ans d'expérience.",
    "Nous recherchons des ingénieurs pour Acme, forte de 15 ans d'expérience.",
    "Acme, forte de 15 ans d'expérience, votre partenaire de confiance.",
  ]) assert.equal(parseYearsRequirement(text).display, 'none stated', text);
});

test('beginners refused after a hyphenated word are no other way in', () => {
  const text = '5 Jahre Berufserfahrung. Keine Quer- und Berufseinsteiger sind willkommen.';
  assert.equal(parseYearsRequirement(text).display, '5+');
});

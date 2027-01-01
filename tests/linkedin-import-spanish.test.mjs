import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkedInJobsFromText, linkedInOffers } from '../lib/linkedin-import.mjs';

const LINK = 'Ver anuncio de empleo: https://www.linkedin.com/comm/jobs/view/4000000021/?trk=x';

function firstOffer(lines) {
  const text = lines.join('\n');
  const [offer] = linkedInOffers(linkedInJobsFromText(text), text);
  return offer;
}

for (const badge of [
  'Solicitar con perfil y CV',
  'Esta empresa busca personal activamente',
  '1 contacto',
  '1.234 contactos',
  '1 antiguo empleado',
  '1 persona estudió en la misma institución educativa que tú',
  '205 personas estudiaron en la misma institución educativa que tú',
]) {
  test(`the Spanish badge "${badge}" above the link does not become the title`, () => {
    const offer = firstOffer(['Diseñador/a', 'Example Corp', 'Remote, ES', '', badge, LINK]);
    assert.equal(offer.title, 'Diseñador/a');
    assert.equal(offer.company, 'Example Corp');
    assert.equal(offer.location, 'Remote, ES');
  });
}

test('the sentence that opens a Spanish alert is not taken as the title of its first job (#8732)', () => {
  const offer = firstOffer([
    'Hola, Alex:',
    'Example Corp está contratando para un puesto de Diseñador/a. Te lo enviamos a partir de tu alerta de «Diseñador».',
    'Diseñador/a',
    'Example Corp',
    'Remote, ES',
    '',
    'Esta empresa busca personal activamente',
    'Solicitar con perfil y CV',
    LINK,
  ]);
  assert.equal(offer.title, 'Diseñador/a');
  assert.equal(offer.company, 'Example Corp');
  assert.equal(offer.location, 'Remote, ES');
});

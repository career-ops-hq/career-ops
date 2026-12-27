import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCvMarkdown } from '../scripts/export-ats-text.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/export-ats-text.mjs', import.meta.url));

const cv = `# Alex Example

## Resumen profesional

Desarrollo aplicaciones web.

## **[Experiencia laboral]{.smallcaps}**

### Taller Ejemplo -- Madrid

**Desarrolladora web**
2020-2024

- Mantuve la API.

## Educación

- Ingeniería Informática, Universidad Ejemplo (2020)

## Habilidades técnicas

- TypeScript, PostgreSQL

## Certificaciones

- Certificado Ejemplo

## Proyectos destacados

### Catálogo

- Publiqué un catálogo.
`;

test('ATS CLI exports all sections from a Spanish CV when the profile has no overrides', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'co-export-ats-aliases-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const profilePath = join(home, 'profile.yml');
  const cvPath = join(home, 'cv.md');
  writeFileSync(profilePath, '{}\n');
  writeFileSync(cvPath, cv);
  const result = spawnSync(process.execPath, [SCRIPT, '--profile', profilePath, '--cv', cvPath], {
    cwd: home,
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  assert.equal(result.stdout.trim(), [
    '--- PERSONAL INFORMATION ---\nName: Alex Example',
    '--- SUMMARY ---\nDesarrollo aplicaciones web.',
    '--- KEY SKILLS ---\nTypeScript, PostgreSQL',
    '--- EXPERIENCE ---\nDesarrolladora web at Taller Ejemplo, Madrid (2020-2024)\n- Mantuve la API.',
    '--- EDUCATION ---\nIngeniería Informática - Universidad Ejemplo (2020)',
    '--- CERTIFICATIONS ---\nCertificado Ejemplo',
    '--- PROJECTS ---\nCatálogo\n- Publiqué un catálogo.',
  ].join('\n\n'));
});

test('localized heading aliases keep their assigned section, including project experience', () => {
  const parsed = parseCvMarkdown(`## [Expérience professionnelle](#work) ##

### Atelier Exemple

**Développeuse**
2020-2024

## Projekterfahrung

### Katalog

- Katalog veröffentlicht.

## Compétences

- SQL
`);
  assert.deepEqual(parsed.experience.map(({ company }) => company), ['Atelier Exemple']);
  assert.deepEqual(parsed.projects, [{ name: 'Katalog', bullets: ['Katalog veröffentlicht.'] }]);
  assert.deepEqual(parsed.skills, ['SQL']);
});

test('ATS-specific English headings remain supported alongside the shared aliases', () => {
  const parsed = parseCvMarkdown(`## Recent engineering (last 12 months)

### Workshop

**Engineer**
2020-2024

## Skills & Competencies

- Go
`);
  assert.deepEqual(parsed.experience.map(({ company }) => company), ['Workshop']);
  assert.deepEqual(parsed.skills, ['Go']);
});

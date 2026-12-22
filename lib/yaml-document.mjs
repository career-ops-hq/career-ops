import * as yaml from 'js-yaml';

/**
 * True when `text` holds anything besides blank lines and comments.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function hasYamlContent(text) {
  return String(text ?? '').split(/\r\n?|\n/).some((line) => {
    const t = line.trim();
    return t !== '' && !t.startsWith('#');
  });
}

/**
 * Parse one YAML document. Empty and comment-only text is an empty document
 * and yields null, as it did on js-yaml 4; js-yaml 5 throws on it instead.
 * Malformed YAML still throws.
 *
 * @param {string} text
 * @param {import('js-yaml').LoadOptions} [options]
 * @returns {unknown}
 */
export function loadYaml(text, options) {
  // A UTF-8 byte-order mark (Notepad's "UTF-8 with BOM", PowerShell 5.1's
  // Set-Content -Encoding UTF8) is not content. js-yaml 5.3.0 skips it but
  // still reads the next character as mid-line, so a file that opens with a
  // comment, as portals.yml and profile.yml do from their templates, fails at
  // 1:2. The root package-lock.json is gitignored, so an install keeps the
  // js-yaml it first resolved: strip the mark here, once, for every reader.
  const source = String(text ?? '').replace(/^﻿/, '');
  return hasYamlContent(source) ? yaml.load(source, options) : null;
}

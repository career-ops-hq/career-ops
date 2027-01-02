// The web Explore fallback for scanners without `matchedKeyword` mirrors the
// core's title-keywords.mjs; this parity test runs the same titles and
// keywords through both so a rule change on either side fails here.
//
// Run: node --test web/tests/lib/title-keyword-fallback-parity.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  foldTitle as coreFoldTitle,
  compilePositiveKeyword as coreCompilePositiveKeyword,
} from "../../../title-keywords.mjs";
import {
  foldTitle as webFoldTitle,
  compilePositiveKeyword as webCompilePositiveKeyword,
  firstMatch as webFirstMatch,
} from "../../src/lib/core/title-keyword-fallback.mjs";

const TITLES = [
  "Data Analyst",
  "TECNICO CONTROL DE PRODUCCION",
  "Técnico Control de Producción",
  "Support Intern",
  "Internal Tools Engineer",
  "Agentic Platform Lead",
  "Reagents Specialist",
  "Director of Engineering",
  "Senior Director, Platform Engineering",
  "Maintenance Manager",
  "AI Engineer",
  "AI全栈工程师",
  "AIエンジニア",
  "AI엔지니어",
  "VP of Development",
  "Yazılım Mühendisi",
  "YAZILIM MUHENDISI",
  "R&D .NET Developer",
  "C++ Engineer",
  "Product\u00a0Manager",
  "Product   Manager",
  "Senior Data Manager",
];

const KEYWORDS = [
  "data",
  "data analyst",
  "Producción",
  "produccion",
  "word:intern",
  "intern",
  "stem:agent",
  "agent",
  "director + engineering",
  "director + ai",
  "Manager",
  "AI",
  "ai",
  "vp",
  "word:vp",
  "word:",
  "stem:",
  "word:go",
  "go",
  "Yazılım",
  "YAZILIM",
  "engineer",
  "R&D",
  ".NET",
  "C++",
  "product manager",
  "data + manager",
  "manager + data",
  "senior + data + manager",
];

test("foldTitle matches the core on accents, non-decomposing letters and whitespace", () => {
  for (const title of TITLES) {
    assert.equal(webFoldTitle(title), coreFoldTitle(title), JSON.stringify(title));
  }
});

test("compilePositiveKeyword matches the core for every title and keyword", () => {
  for (const title of TITLES) {
    const webLower = webFoldTitle(title);
    const coreLower = coreFoldTitle(title);
    for (const keyword of KEYWORDS) {
      const web = webCompilePositiveKeyword(webFoldTitle(keyword).trim())(webLower);
      const core = coreCompilePositiveKeyword(coreFoldTitle(keyword).trim())(coreLower);
      assert.equal(web, core, `${JSON.stringify(title)} with ${JSON.stringify(keyword)}`);
    }
  }
});

const POSITIVE_LISTS = [
  ["data", "Producción", "word:intern", "stem:agent", "director + engineering", "AI", "Manager"],
  ["Manager", "data", "AI"],
  ["ai", "AI", "engineer"],
  ["word:intern", "intern"],
  ["director + engineering", "director + ai", "Manager"],
  ["director + ai", "director + engineering"],
  ["stem:agent", "word:agent", "agent"],
  ["Producción", "produccion"],
  ["", null, 42, "data"],
];

function coreFirstMatch(title, positives) {
  const lower = coreFoldTitle(title);
  for (const k of positives) {
    if (typeof k !== "string" || !k.trim()) continue;
    if (coreCompilePositiveKeyword(coreFoldTitle(k).trim())(lower)) return k;
  }
  return undefined;
}

test("firstMatch picks the same keyword as the core matcher, in keyword order", () => {
  for (const title of TITLES) {
    for (const positives of POSITIVE_LISTS) {
      assert.equal(
        webFirstMatch(title, positives),
        coreFirstMatch(title, positives),
        `${JSON.stringify(title)} with ${JSON.stringify(positives)}`,
      );
    }
  }
});

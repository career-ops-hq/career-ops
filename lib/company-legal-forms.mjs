// Trailing legal forms and group words that one source writes and another
// drops ("Acme GmbH" / "Acme", "Acme Labs, Inc." / "Acme Labs").
//
// Shared by the two name keys that have to treat them as the same employer:
// discover-ats.mjs (an employer-registry row's name against a company name) and
// confirm-at-employer.mjs (a portal or scan-history company against a name).
// Keep the two stripping the same suffixes; the keys themselves differ (one
// keeps word boundaries, the other folds to one token).
export const LEGAL = /(?:[\s,]+(?:GmbH(?:\s*&\s*Co\.?\s*KG)?|mbH|AG|SE|KGaA|KG|Inc\.?|Ltd\.?|LLC|B\.V\.|S\.A\.|Holding|Group))+\s*$/i;

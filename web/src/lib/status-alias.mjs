// Status alias → canonical stage, mirroring `templates/states.yml`.
//
// Pure JS (no TS types) so it can be imported both by format.ts and by a
// `node --test` unit test, matching funnel-tiles.mjs / clean-chips.mjs /
// stream-parse.mjs.
//
// This map is a LITERAL rather than a read of states.yml because format.ts is
// node-free on purpose — it is imported by client components, so it cannot
// touch fs at runtime. The map has to ship in the bundle as data.
//
// Kept honest by tests/lib/status-alias.test.mjs, which loads states.yml and
// asserts every alias in it resolves here. A copy with nothing checking it is
// what #2249 fixed by hand for `Hired` and what drifted again as #2917.
//
// Entries marked `web-only` have no counterpart in states.yml; they predate it
// and are kept so this cannot regress an existing tracker. The sync is
// one-directional: states.yml is a floor, not a cap.

/** @type {Record<string, string>} */
export const STATUS_ALIAS = {
  // Evaluated — states.yml `evaluated`
  evaluada: "EVALUATED",
  condicional: "EVALUATED",
  hold: "EVALUATED",
  evaluar: "EVALUATED",
  verificar: "EVALUATED",
  "değerlendirildi": "EVALUATED",
  degerlendirildi: "EVALUATED",
  "已评估": "EVALUATED",
  "已評估": "EVALUATED",
  evaluado: "EVALUATED", // web-only: not in states.yml
  "évalué": "EVALUATED",
  "évaluée": "EVALUATED",
  evalue: "EVALUATED",
  evaluee: "EVALUATED",
  // Speculative — states.yml `speculative`
  spec: "SPECULATIVE",
  gambit: "SPECULATIVE",
  // Applied — states.yml `applied`
  aplicado: "APPLIED",
  enviada: "APPLIED",
  aplicada: "APPLIED",
  sent: "APPLIED",
  "başvuruldu": "APPLIED",
  basvuruldu: "APPLIED",
  "已投递": "APPLIED",
  "已申请": "APPLIED",
  "已投遞": "APPLIED",
  "已申請": "APPLIED",
  "postulé": "APPLIED",
  "postulée": "APPLIED",
  postule: "APPLIED",
  postulee: "APPLIED",
  "candidature envoyée": "APPLIED",
  "candidature envoyee": "APPLIED",
  // Responded — states.yml `responded`
  respondido: "RESPONDED",
  "yanıt verildi": "RESPONDED",
  "yanıt_verildi": "RESPONDED",
  "yanit verildi": "RESPONDED",
  yanit_verildi: "RESPONDED",
  respondida: "RESPONDED", // web-only: not in states.yml
  "已回复": "RESPONDED",
  "已回覆": "RESPONDED",
  contestada: "RESPONDED", // web-only: not in states.yml
  "répondu": "RESPONDED",
  repondu: "RESPONDED",
  // Assessment — states.yml `assessment`
  screening: "ASSESSMENT",
  "online assessment": "ASSESSMENT",
  online_assessment: "ASSESSMENT",
  "online screening": "ASSESSMENT",
  "笔试": "ASSESSMENT",
  "测评": "ASSESSMENT",
  "筆試": "ASSESSMENT",
  "測評": "ASSESSMENT",
  "test technique": "ASSESSMENT",
  // Interview — states.yml `interview`
  entrevista: "INTERVIEW",
  "mülakat": "INTERVIEW",
  mulakat: "INTERVIEW",
  "面试": "INTERVIEW",
  "面試": "INTERVIEW",
  entretien: "INTERVIEW",
  // Offer — states.yml `offer`
  oferta: "OFFER",
  teklif: "OFFER",
  "录用": "OFFER",
  "錄用": "OFFER",
  offre: "OFFER",
  // Rejected — states.yml `rejected`
  rechazado: "REJECTED",
  rechazada: "REJECTED",
  reddedildi: "REJECTED",
  "已拒绝": "REJECTED",
  "被拒": "REJECTED",
  "已拒絕": "REJECTED",
  "refusé": "REJECTED",
  "refusée": "REJECTED",
  refuse: "REJECTED",
  refusee: "REJECTED",
  "rejeté": "REJECTED",
  "rejetée": "REJECTED",
  rejete: "REJECTED",
  rejetee: "REJECTED",
  // Timeout — states.yml `timeout`
  timed_out: "TIMEOUT",
  "timed out": "TIMEOUT",
  no_response: "TIMEOUT",
  "no response": "TIMEOUT",
  "no reply": "TIMEOUT",
  no_reply: "TIMEOUT",
  "sin respuesta": "TIMEOUT",
  "已超时": "TIMEOUT",
  "已超時": "TIMEOUT",
  "超时": "TIMEOUT",
  "超時": "TIMEOUT",
  "sans réponse": "TIMEOUT",
  sans_reponse: "TIMEOUT",
  "yanıt yok": "TIMEOUT",
  yanit_yok: "TIMEOUT",
  "yanit yok": "TIMEOUT",
  // Offline — states.yml `offline`
  closed: "OFFLINE",
  expired: "OFFLINE",
  "position closed": "OFFLINE",
  "posting closed": "OFFLINE",
  posting_closed: "OFFLINE",
  "已下线": "OFFLINE",
  "已下線": "OFFLINE",
  "下线": "OFFLINE",
  "下線": "OFFLINE",
  "offre fermée": "OFFLINE",
  offre_fermee: "OFFLINE",
  // Discarded — states.yml `discarded`
  descartado: "DISCARDED",
  descartada: "DISCARDED",
  cerrada: "DISCARDED",
  cancelada: "DISCARDED",
  "iptal edildi": "DISCARDED",
  iptal_edildi: "DISCARDED",
  "ıptal edildi": "DISCARDED",
  "ıptal_edildi": "DISCARDED",
  lapsed: "DISCARDED",
  "已放弃": "DISCARDED",
  "放弃": "DISCARDED",
  "已关闭": "DISCARDED",
  "已放棄": "DISCARDED",
  "放棄": "DISCARDED",
  "已關閉": "DISCARDED",
  "abandonné": "DISCARDED",
  "abandonnée": "DISCARDED",
  abandonne: "DISCARDED",
  abandonnee: "DISCARDED",
  duplicado: "DISCARDED", // web-only: not in states.yml
  repost: "DISCARDED", // web-only: not in states.yml
  // SKIP — states.yml `skip`
  no_aplicar: "SKIP",
  "no aplicar": "SKIP",
  skip: "SKIP",
  monitor: "SKIP",
  "geo blocker": "SKIP",
  geo_blocker: "SKIP",
  "uygun değil": "SKIP",
  "uygun_değil": "SKIP",
  "uygun degil": "SKIP",
  uygun_degil: "SKIP",
  "不投": "SKIP",
  "跳过": "SKIP",
  "跳過": "SKIP",
  "ne pas postuler": "SKIP",
  // Hired — states.yml `hired`
  contratado: "HIRED",
  contratada: "HIRED",
  hired: "HIRED",
  accepted: "HIRED",
  accept: "HIRED",
  "kabul edildi": "HIRED",
  kabul_edildi: "HIRED",
  "işe alındı": "HIRED",
  "ise alindi": "HIRED",
  "işe alindi": "HIRED",
  "已入职": "HIRED",
  "已入職": "HIRED",
  "embauché": "HIRED",
  "embauchée": "HIRED",
  embauche: "HIRED",
  embauchee: "HIRED",
};

/**
 * Fold raw status text to a lookup key.
 *
 * Mirrors foldStatusInput() in tracker-utils.mjs (#2705). The `\u0307` strip is
 * what makes a capitalised Turkish status resolve: JS lowercases `İ` to `i` +
 * U+0307 COMBINING DOT ABOVE, so "İşe alındı" keys as "i̇şe alındı" and misses
 * the "işe alındı" entry. Real tracker rows are capitalised, so without this
 * the alias table is only reachable by input that is already lowercase.
 *
 * NFKC and NOT NFD, deliberately: NFD decomposes precomposed letters too, so
 * the same strip would reach the dots of ż / ė / ġ and collapse Żubr onto
 * Zubr, Ėmė onto Eme, Ġenerali onto Generali.
 *
 * Markdown bold is stripped because AGENTS.md forbids it in the status field —
 * which is exactly why it turns up there.
 *
 * @param {string} s - Raw status text from the tracker.
 * @returns {string} Lookup key.
 */
function foldStatus(s) {
  return String(s ?? "")
    .replace(/\*\*/g, "")
    .trim()
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\u0307/gu, "");
}

/**
 * Normalize a raw tracker status to a canonical stage token.
 *
 * Unknown input is passed through uppercased rather than rejected, so a status
 * this map has never seen still renders as itself. Consumers substring-test the
 * result, which is why an alias missing from the map above resolves to no stage
 * at all — see tests/lib/status-alias.test.mjs.
 *
 * @param {string} s - Raw status text from the tracker.
 * @returns {string} Canonical stage token, or the uppercased input.
 */
export function canonStatus(s) {
  const k = foldStatus(s);
  if (k === "" || k === "—" || k === "-") return "DISCARDED";
  return Object.hasOwn(STATUS_ALIAS, k) ? STATUS_ALIAS[k] : k.toUpperCase();
}

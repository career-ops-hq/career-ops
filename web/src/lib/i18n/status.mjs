/**
 * Translate only canonical tracker statuses from `CANONICAL_STATES` using
 * literal `t("...")` calls. Unknown or custom values are returned as written.
 */
export function translateStatus(t, status) {
  switch (status) {
    case "Evaluated":
      return t("Evaluated");
    case "Speculative":
      return t("Speculative");
    case "Applied":
      return t("Applied");
    case "Responded":
      return t("Responded");
    case "Assessment":
      return t("Assessment");
    case "Interview":
      return t("Interview");
    case "Offer":
      return t("Offer");
    case "Hired":
      return t("Hired");
    case "Rejected":
      return t("Rejected");
    case "Timeout":
      return t("Timeout");
    case "Offline":
      return t("Offline");
    case "Discarded":
      return t("Discarded");
    case "SKIP":
      return t("SKIP");
    default:
      return status;
  }
}

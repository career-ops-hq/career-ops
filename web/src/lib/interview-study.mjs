/**
 * Client-safe study plan topic helper (no Node built-ins).
 * Ensures short plans (1-3 days) still surface final-day preparation rather than
 * shadowing `dayIndex === totalDays - 1` behind fixed early-day checks.
 *
 * @param {number} dayIndex
 * @param {number} totalDays
 * @returns {string}
 */
export function studyPlanDayTopic(dayIndex, totalDays) {
  const days = Math.max(1, Math.floor(totalDays || 1));
  if (days === 1) {
    return "System Architecture, Core Stories & Final Mock Run";
  }
  if (dayIndex === 0) {
    return "Deep Dive: System Architecture & Core Requirements";
  }
  if (dayIndex === days - 1) {
    return "Final Mock Run, Questions for Interviewers, Rest";
  }
  if (dayIndex === 1) {
    return "STAR+R Stories Alignment (Scale, Conflict, Delivery)";
  }
  if (dayIndex === 2) {
    return "Live Coding & API Design Practice";
  }
  return "Technical Deep-dive & Edge Case Exploration";
}

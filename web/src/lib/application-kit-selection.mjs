export function selectApplicationKit({ activeKit, drafts = {}, savedKit }) {
  const nextDrafts = activeKit ? { ...drafts, [activeKit.id]: activeKit } : { ...drafts };
  return { kit: nextDrafts[savedKit.id] || savedKit, drafts: nextDrafts };
}

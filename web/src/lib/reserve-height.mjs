// Pure rules for components/ui/reserve-height.tsx (kept here so node --test can
// import them without a build step).

/** Width bands: a block's height depends on how wide the page is. */
const BAND_PX = 160;

/** Storage key for a block's last height at this viewport width. */
export function reserveHeightKey(id, viewportWidth) {
  const band = Math.max(0, Math.floor(Number(viewportWidth) / BAND_PX) || 0);
  return `co-reserve:${id}:${band}`;
}

/** Lift the reservation once the content has grown to (almost) the reserved height. */
export function shouldRelease(height, reserved) {
  if (!(reserved > 0)) return true;
  return height >= reserved - 2;
}

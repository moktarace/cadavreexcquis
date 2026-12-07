/** Durée lisible, arrondie à la minute: 780 → « 13 min », 16980 → « 4 h 43 », 3600 → « 1 h ». */
export function formatDuration(seconds: number): string {
  const m = Math.max(0, Math.round(seconds / 60));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${String(r).padStart(2, '0')}` : `${h} h`;
}

/** Fourchette lisible: « 13 à 19 min », « 4 h 43 à 6 h 49 »; une durée unique donne « environ 20 min ». */
export function formatRange(lowSeconds: number, highSeconds: number): string {
  const lo = Math.round(lowSeconds / 60);
  const hi = Math.round(highSeconds / 60);
  if (lo === hi) return `environ ${formatDuration(lowSeconds)}`;
  if (hi < 60) return `${lo} à ${hi} min`;
  return `${formatDuration(lowSeconds)} à ${formatDuration(highSeconds)}`;
}

/** Formats longs (32 et 64 cases): au-delà de 16 cases, la progression et la consultation de la BD deviennent compactes (jamais 64 miniatures d'un coup). */
export const COMPACT_ABOVE = 16;
/** À partir de 32 cases: « Format longue durée ». */
export const LONG_FORMAT_FROM = 32;
/** Dernières cases survivantes gardées sous les yeux dans la progression compacte. */
export const TAIL = 4;
/** Cases par page dans la consultation de la planche complète. */
export const PAGE = 16;

export const isCompact = (total: number) => total > COMPACT_ABOVE;
export const isLongFormat = (total: number) => total >= LONG_FORMAT_FROM;
export const pageCount = (total: number, size = PAGE) => Math.max(1, Math.ceil(total / size));

/** Cases d'une page (indices depuis 0, `to` exclu) et son libellé « Cases 17 à 32 ». */
export function pageSlice(page: number, total: number, size = PAGE): { from: number; to: number; label: string } {
  const from = Math.min(Math.max(page, 0), pageCount(total, size) - 1) * size;
  const to = Math.min(from + size, total);
  return { from, to, label: `Cases ${from + 1} à ${to}` };
}

/** Indices (depuis 0) des dernières cases survivantes, de la plus ancienne à la plus récente. */
export const tailIndexes = (done: number, n = TAIL): number[] => Array.from({ length: Math.min(n, done) }, (_, i) => done - Math.min(n, done) + i);

export const progressPercent = (done: number, total: number) => (total > 0 ? Math.round((Math.min(Math.max(done, 0), total) / total) * 100) : 0);

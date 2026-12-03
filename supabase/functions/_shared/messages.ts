export type NotificationKind =
  | 'impro_started'
  | 'impro_draw'
  | 'impro_vote'
  | 'impro_survivor'
  | 'impro_finished'
  | 'impro_expiring';

export interface PushMessage {
  title: string;
  body: string;
  /** Chemin relatif ouvert au clic (jamais une URL externe). */
  url: string;
  /** Les notifications de même étiquette se remplacent au lieu de s'empiler. */
  tag: string;
}

export interface NotificationPayload {
  url?: unknown;
}

export function safePath(url: unknown): string {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') && !url.includes('\\') ? url : '/';
}

/** Texte final d'une notification Cases Impro. Un seul message par partie et par type: le tag remplace le précédent. */
export function buildMessage(kind: NotificationKind, _count: number, payload: NotificationPayload): PushMessage {
  const url = safePath(payload.url);
  const tag = `impro:${url}`;
  switch (kind) {
    case 'impro_started':
      return { title: 'Cases Impro', body: 'La partie commence : dessine la première case !', url, tag };
    case 'impro_draw':
      return { title: 'Cases Impro', body: 'Une case survivante a été choisie. Dessine la prochaine case !', url, tag };
    case 'impro_vote':
      return { title: 'Cases Impro', body: 'Les votes sont ouverts : choisis ta case préférée.', url, tag };
    case 'impro_survivor':
      return { title: 'Cases Impro', body: 'Une case survivante a été choisie. Viens la découvrir !', url, tag };
    case 'impro_finished':
      return { title: 'Cases Impro', body: 'La BD est terminée ! Exporte-la avant la suppression des dessins.', url, tag };
    case 'impro_expiring':
      return { title: 'Cases Impro', body: 'Tes dessins seront supprimés demain. Exporte la BD si tu veux la garder.', url, tag };
  }
}

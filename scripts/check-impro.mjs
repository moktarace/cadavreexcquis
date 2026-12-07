// Cases Impro: contrôles SQL du moteur (PGlite = vrai moteur Postgres, mais ni Supabase, ni Storage, ni connexions concurrentes).
import { boot } from './sql-harness.mjs';

const { db, as, check, expectErr, results, users, close } = await boot(['alice', 'bob', 'chloe', 'dan', 'eve', 'fay', 'zoe']);
const NAMES = ['alice', 'bob', 'chloe', 'dan', 'eve', 'fay'];

// Appelle une RPC en tant qu'utilisateur. Le limiteur d'appels est remis à zéro (sauf demande) pour jouer des parties entières vite.
const rpc = async (u, fn, args = [], keepLimits = false) => {
  if (!keepLimits) await db.exec('delete from rate_limits');
  const ph = args.map((_, i) => `$${i + 1}`).join(',');
  return (await as(users[u], `select public.${fn}(${ph}) r`, args))[0].r;
};
const view = (u, g) => rpc(u, 'impro_get_game', [g]);
// La limite de parties asynchrones en cours (0022) s'appliquerait aux scénarios qui en enchaînent des dizaines avec les mêmes joueurs:
// on clôt d'abord leurs parties précédentes (sauf `keep`), comme le ferait le temps qui passe.
const clearFor = async (names) => {
  await db.exec('alter table impro_games disable trigger impro_games_guard');
  await db.query("update impro_games set status = 'abandoned', ended_reason = 'cancelled', finished_at = now(), expires_at = now() + interval '48 hours', deadline_at = null where mode = 'async' and status in ('lobby', 'drawing', 'voting') and id in (select game_id from impro_players where user_id = any($1) and status = 'active')", [names.map((n) => users[n])]);
  await db.exec('alter table impro_games enable trigger impro_games_guard');
};
const create = async (u, mode, o = {}) => {
  if (mode === 'async' && !o.keep) await clearFor([u]);
  const r = await rpc(u, 'impro_create_game', [mode, o.visibility ?? (mode === 'live' ? 'invite' : 'invite'), o.theme ?? 'Un thème de test', o.total ?? 4, o.max ?? null, o.draw ?? null, o.vote ?? null, o.plays ?? true, o.secret ?? false]);
  return { id: r.game.id, token: r.game.invite_token, display: r.game.display_token };
};
const join = (u, g) => rpc(u, 'impro_join', [g.token]);
const lobby = async (mode, host, others, o = {}) => {
  if (mode === 'async' && !o.keep) await clearFor([host, ...others]);
  const g = await create(host, mode, { max: others.length + 1, ...o, keep: true });
  for (const n of others) await join(n, g);
  return g;
};
let seq = 0;
const upload = async (u, g, sub) => {
  const path = `${users[u]}/${g.id ?? g}/${sub}.png`;
  await as(users[u], `insert into storage.objects(bucket_id, name, owner, metadata) values ('impro', $1, $2, '{"size":1000,"mimetype":"image/png"}')`, [path, users[u]]);
  return path;
};
const submit = async (u, g, pos) => {
  const sub = crypto.randomUUID();
  const path = await upload(u, g, sub);
  seq++;
  return rpc(u, 'impro_submit_proposal', [g.id ?? g, pos, sub, path]);
};
const pid = async (g, pos, author) => (await db.query('select id from impro_proposals where game_id = $1 and position = $2 and author_id = $3', [g.id, pos, users[author]])).rows[0]?.id;
const vote = async (u, g, pos, author) => rpc(u, 'impro_vote', [g.id, pos, await pid(g, pos, author)]);
const raw = async (sql, params) => (await db.query(sql, params)).rows;
// Remonte le temps d'une partie (le garde-fou normal réinitialise l'activité à chaque mise à jour).
const backdate = async (g, { deadline = false, activityDays = 0 } = {}) => {
  await db.exec('alter table impro_games disable trigger impro_games_guard');
  if (deadline) await db.query("update impro_games set deadline_at = now() - interval '10 seconds' where id = $1 and deadline_at is not null", [g.id]);
  if (activityDays) await db.query('update impro_games set last_activity_at = now() - make_interval(days => $2) where id = $1', [g.id, activityDays]);
  await db.exec('alter table impro_games enable trigger impro_games_guard');
};
// La tâche planifiée tourne sans utilisateur: on efface l'identité laissée par le dernier appel client.
const cron = async () => { await db.exec("select set_config('request.jwt.claim.sub', '', false)"); return (await db.query('select public.impro_advance_due() n')).rows[0].n; };

/** Joue une case async: tout le monde dessine; chacun vote pour l'auteur suivant (cercle); renvoie la vue finale de la case. */
const playRound = async (g, names, pos) => {
  for (const n of names) await submit(n, g, pos);
  const v = await view(names[0], g.id);
  if (v.status === 'voting') {
    for (let i = 0; i < names.length; i++) await vote(names[i], g, pos, names[(i + 1) % names.length]);
  }
  return view(names[0], g.id);
};

// ───────────── Paramètres, droits fermés ─────────────
await check('impro_rules: durées centralisées', async () => {
  const r = await rpc('alice', 'impro_rules');
  if (r.retention_hours !== 48 || r.reminder_hours !== 24 || r.abandon_days !== 7 || r.empty_rounds_max !== 2 || r.recruit.empty_abandon_hours !== 48 || r.recruit.resume_ratio !== 0.5) throw new Error(JSON.stringify(r));
  if (r.live.draw_seconds !== 180 || r.live.vote_seconds !== 60 || r.players.async_min !== 2 || r.players.async_max !== 10 || r.players.async_default !== 3 || r.players.live_min !== 2 || r.players.live_default !== 4 || r.total_cases.default !== 4) throw new Error(JSON.stringify(r));
});
await check('tables fermées: aucune lecture ni écriture directe (privilèges retirés, puis RLS seule)', async () => {
  const g = await create('alice', 'live');
  const T = ['impro_games', 'impro_players', 'impro_proposals', 'impro_votes', 'impro_results', 'impro_viewers'];
  // 1re barrière: aucun privilège de table pour les clients.
  for (const t of T) {
    await expectErr('permission denied', () => as(users.alice, `select * from ${t}`));
    await expectErr('permission denied', () => as(null, `select * from ${t}`));
  }
  await expectErr('permission denied', () => as(users.alice, 'update impro_games set theme = $1 where id = $2', ['x', g.id]));
  await expectErr('permission denied', () => as(users.alice, `insert into impro_votes(game_id, position, voter_id, proposal_id) values ($1, 1, $2, $3)`, [g.id, users.alice, g.id]));
  // 2e barrière: même si un privilège était rendu par erreur, la RLS (aucune politique) ne laisse rien passer.
  await db.exec(`grant all on ${T.join(', ')} to authenticated, anon`);
  try {
    for (const t of T) if ((await as(users.alice, `select * from ${t}`)).length) throw new Error(`${t} lisible`);
    if ((await as(users.alice, 'update impro_games set theme = $1 where id = $2 returning id', ['x', g.id])).length) throw new Error('mise à jour directe acceptée');
    await expectErr('row-level security', () => as(users.alice, `insert into impro_votes(game_id, position, voter_id, proposal_id) values ($1, 1, $2, $3)`, [g.id, users.alice, g.id]));
    if ((await as(null, 'select * from impro_games')).length) throw new Error('anon lit les parties');
  } finally {
    await db.exec(`revoke all on ${T.join(', ')} from authenticated, anon`);
  }
  await expectErr('permission denied', () => as(users.alice, 'select impro_view($1, $2)', [g.id, users.alice]));
  await expectErr('permission denied', () => as(users.alice, 'select impro_advance_due()'));
  await expectErr('permission denied', () => as(users.alice, 'select impro_close_voting($1)', [g.id]));
});

await check('contrat: la vue JSON expose exactement les champs attendus par le client (src/impro/types.ts)', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe']);
  await submit('alice', g, 1); await submit('bob', g, 1); await submit('chloe', g, 1);
  const v = await view('alice', g.id);
  const keys = 'id mode status step visibility recruiting theme theme_secret total_cases position min_players max_players draw_seconds vote_seconds host_plays host deadline_at paused seconds_left server_now rev role is_host is_player my_action invite_token display_token counts players proposals cases my_proposal my_vote created_at finished_at expires_at purged_at ended_reason phase_at coin_pending rules_card'.split(' ');
  if (Object.keys(v).sort().join() !== [...keys].sort().join()) throw new Error(`écart: ${Object.keys(v).filter((k) => !keys.includes(k))} / ${keys.filter((k) => !(k in v))}`);
  const pk = 'id position label image_path mine author votes selected'.split(' ');
  if (Object.keys(v.proposals[0]).sort().join() !== [...pk].sort().join()) throw new Error(`proposition: ${Object.keys(v.proposals[0])}`);
  const pl = 'seat nickname status is_host is_me done'.split(' ');
  if (Object.keys(v.players[0]).sort().join() !== [...pl].sort().join()) throw new Error(`joueur: ${Object.keys(v.players[0])}`);
});

// ───────────── Création et lobby ─────────────
await check('création async: valeurs par défaut (3 joueurs, 2 au minimum, 4 cases, 24 h, 24 h), le créateur joue', async () => {
  const r = await rpc('alice', 'impro_create_game', ['async', 'invite', null, 4, null, null, null, true, false]);
  const v = r.game;
  if (v.max_players !== 3 || v.total_cases !== 4 || v.draw_seconds !== 86400 || v.vote_seconds !== 86400 || v.status !== 'lobby' || v.min_players !== 2) throw new Error(JSON.stringify(v));
  if (!v.theme || v.players.length !== 1 || !v.is_host || !v.display_token) throw new Error(JSON.stringify(v));
});
await check('création live: valeurs par défaut (4 dessinateurs, 2 au minimum, 3 min, 1 min), animateur non joueur possible', async () => {
  const r = await rpc('alice', 'impro_create_game', ['live', 'invite', 'Les pirates', 4, null, null, null, false, false]);
  const v = r.game;
  if (v.draw_seconds !== 180 || v.vote_seconds !== 60 || v.theme !== 'Les pirates' || v.players.length !== 0 || v.host_plays || v.max_players !== 4 || v.min_players !== 2 || v.total_cases !== 4) throw new Error(JSON.stringify(v));
});
await check('configuration invalide refusée', async () => {
  const bad = [['async', 'invite', null, 1, null, null, null, true, false], ['async', 'invite', null, 4, 1, null, null, true, false],
    ['async', 'invite', null, 4, 11, null, null, true, false], ['async', 'invite', null, 4, 4, 5 * 3600, null, true, false],
    ['live', 'open', null, 4, null, null, null, true, false], ['live', 'invite', null, 4, null, 10, null, true, false],
    ['live', 'invite', null, 65, null, null, null, true, false], ['solo', 'invite', null, 4, null, null, null, true, false]];
  for (const a of bad) {
    try { await rpc('alice', 'impro_create_game', a); } catch (e) { if (/INVALID_/.test(e.message)) continue; throw e; }
    throw new Error(`accepté: ${JSON.stringify(a)}`);
  }
  await rpc('alice', 'impro_create_game', ['async', 'invite', null, 8, 6, 12 * 3600, 48 * 3600, true, false]);
  await rpc('alice', 'impro_create_game', ['async', 'open', null, 16, 10, null, null, true, false]);
});
await check('deux dessinateurs suffisent: création async et live à deux', async () => {
  const a = (await rpc('alice', 'impro_create_game', ['async', 'invite', null, 4, 2, null, null, true, false])).game;
  const l = (await rpc('alice', 'impro_create_game', ['live', 'invite', null, 4, 2, null, null, true, false])).game;
  if (a.max_players !== 2 || a.min_players !== 2 || l.max_players !== 2 || l.min_players !== 2) throw new Error(JSON.stringify([a.max_players, l.max_players]));
  await join('bob', { token: a.invite_token });
  const started = await view('alice', a.id);
  if (started.status !== 'drawing' || started.counts.players !== 2) throw new Error(`async à deux non lancée: ${started.status}`);
  await join('bob', { token: l.invite_token });
  await rpc('alice', 'impro_host_step', [l.id, 'lobby']);
  if ((await view('alice', l.id)).status !== 'drawing') throw new Error('live à deux non lancé');
});
await check('limiteur: au plus 8 créations par heure et par joueur', async () => {
  await db.exec('delete from rate_limits');
  await expectErr('RATE_LIMITED', async () => { for (let i = 0; i < 9; i++) await rpc('fay', 'impro_create_game', ['live', 'invite', null, 4, null, null, null, true, false], true); });
});
await check('lobby: invitation, aperçu, places, doublons, départ', async () => {
  const g = await create('alice', 'async', { max: 4 });
  const peek = await rpc('bob', 'impro_peek_invite', [g.token]);
  if (peek.mode !== 'async' || !peek.joinable || peek.players !== 1 || peek.from === undefined || 'invite_token' in peek) throw new Error(JSON.stringify(peek));
  await expectErr('INVITE_NOT_FOUND', () => rpc('bob', 'impro_peek_invite', ['inconnu']));
  await expectErr('INVITE_NOT_FOUND', () => rpc('bob', 'impro_join', ['inconnu']));
  await expectErr('NOT_ENOUGH_PLAYERS', () => rpc('alice', 'impro_start', [g.id]));
  await join('bob', g); await join('bob', g);
  if ((await view('alice', g.id)).players.length !== 2) throw new Error('2 joueurs attendus');
  await expectErr('GAME_NOT_FOUND', () => rpc('bob', 'impro_start', [g.id]));
  await join('chloe', g);
  await join('dan', g);
  const v = await view('alice', g.id);
  if (v.status !== 'drawing' || v.position !== 1) throw new Error(`partie pleine non lancée: ${v.status}`);
  await expectErr('GAME_NOT_OPEN', () => join('eve', g));
});
await check('lobby: quitter libère la place; le créateur async ne peut que annuler', async () => {
  const g = await create('alice', 'async', { max: 3 });
  await join('bob', g);
  await rpc('bob', 'impro_leave', [g.id]);
  if ((await view('alice', g.id)).players.length !== 1) throw new Error('place non libérée');
  await expectErr('HOST_CANNOT_LEAVE', () => rpc('alice', 'impro_leave', [g.id]));
  await join('bob', g);
  const c = await rpc('alice', 'impro_cancel', [g.id]);
  if (c.game.status !== 'abandoned' || c.game.ended_reason !== 'cancelled') throw new Error(JSON.stringify(c.game));
  await rpc('alice', 'impro_cancel', [g.id]);
  await expectErr('GAME_NOT_OPEN', () => join('chloe', g));
});
await check('partie privée isolée: un tiers ne voit, ne vote, ne dessine rien', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe']);
  await expectErr('GAME_NOT_FOUND', () => view('zoe', g.id));
  await expectErr('GAME_NOT_FOUND', () => rpc('zoe', 'impro_get_display', [g.id]));
  await expectErr('GAME_NOT_FOUND', () => rpc('zoe', 'impro_leave', [g.id]));
  await expectErr('GAME_NOT_FOUND', () => rpc('zoe', 'impro_host_step', [g.id, 'lobby']));
  await expectErr('GAME_NOT_FOUND', () => rpc('zoe', 'impro_cancel', [g.id]));
  await expectErr('GAME_NOT_FOUND', () => rpc('zoe', 'impro_update_config', [g.id, 'x']));
  if ((await as(users.zoe, 'select * from impro_my_games()')).length) throw new Error('liste de zoe non vide');
});
await check('configuration modifiable au lobby seulement', async () => {
  const g = await create('alice', 'live', { max: 6 });
  const u = await rpc('alice', 'impro_update_config', [g.id, 'Nouveau thème', 8, 5, 120, 45, false, true]);
  if (u.game.theme !== 'Nouveau thème' || u.game.total_cases !== 8 || u.game.max_players !== 5 || u.game.draw_seconds !== 120 || u.game.host_plays || u.game.players.length) throw new Error(JSON.stringify(u.game));
  await expectErr('INVALID_CONFIG', () => rpc('alice', 'impro_update_config', [g.id, null, 3, 5, 5, null, null, null]));
  await join('bob', g); await join('chloe', g);
  await rpc('alice', 'impro_start', [g.id]);
  await expectErr('ILLEGAL_PHASE', () => rpc('alice', 'impro_update_config', [g.id, 'Trop tard']));
  await expectErr('IMMUTABLE_CONFIG', () => db.query('update impro_games set total_cases = 9 where id = $1', [g.id]));
});
await check('thème secret: caché de l\'aperçu et des joueurs tant que le lobby dure', async () => {
  const g = await create('alice', 'live', { theme: 'Surprise', secret: true });
  const p = await rpc('bob', 'impro_peek_invite', [g.token]);
  await join('bob', g);
  if (p.theme !== null || (await view('bob', g.id)).theme !== null) throw new Error('thème divulgué');
  if ((await view('alice', g.id)).theme !== 'Surprise') throw new Error('animateur privé de son thème');
  await join('chloe', g);
  await rpc('alice', 'impro_start', [g.id]);
  if ((await view('bob', g.id)).theme !== 'Surprise') throw new Error('thème toujours caché');
});

// ───────────── Partie asynchrone complète ─────────────
await check('async: partie de 4 cases, dessin simultané, vote, progression, fin', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe', 'dan'], { total: 4 });
  const team = ['alice', 'bob', 'chloe', 'dan'];
  let v = await view('alice', g.id);
  if (v.status !== 'drawing' || v.position !== 1 || v.my_action !== 'draw' || !v.seconds_left) throw new Error(JSON.stringify(v));
  // Dessin simultané et secret: personne ne voit la proposition d'un autre avant la révélation.
  await submit('alice', g, 1);
  await submit('bob', g, 1);
  v = await view('chloe', g.id);
  if (v.proposals.length !== 0 || v.counts.submitted !== 2 || v.my_action !== 'draw' || v.status !== 'drawing') throw new Error(`fuite: ${JSON.stringify(v.proposals)}`);
  v = await view('alice', g.id);
  if (v.proposals.length !== 1 || !v.proposals[0].mine || v.my_action !== 'wait' || !v.my_proposal) throw new Error('alice ne retrouve pas son dessin');
  await submit('chloe', g, 1);
  await submit('dan', g, 1);
  // Tout le monde a dessiné: les propositions sont révélées anonymes (lettres), le vote est ouvert.
  v = await view('chloe', g.id);
  if (v.status !== 'voting' || v.proposals.length !== 4 || v.my_action !== 'vote') throw new Error(`pas de vote: ${v.status}`);
  if (v.proposals.some((p) => p.author !== null || p.votes !== null || p.selected !== null || !/^[A-D]$/.test(p.label))) throw new Error('auteurs ou votes dévoilés');
  if (new Set(v.proposals.map((p) => p.label)).size !== 4) throw new Error('lettres en double');
  // Chacun vote; le dernier vote clôt le scrutin et ouvre la case suivante, sans variation au rechargement.
  await vote('alice', g, 1, 'bob'); await vote('bob', g, 1, 'chloe'); await vote('chloe', g, 1, 'bob');
  v = await view('dan', g.id);
  if (v.status !== 'voting' || v.cases.length !== 0 || v.counts.voted !== 3) throw new Error('résultat prématuré');
  await vote('dan', g, 1, 'bob');
  v = await view('chloe', g.id);
  if (v.position !== 2 || v.status !== 'drawing' || v.cases.length !== 1 || v.cases[0].author !== 'Joueur' && !v.cases[0].author) throw new Error(JSON.stringify(v.cases));
  if (v.cases[0].method !== 'majority' || v.cases[0].votes !== 3) throw new Error(JSON.stringify(v.cases[0]));
  if ((await pid(g, 1, 'bob')) !== v.cases[0].proposal_id) throw new Error('mauvaise case survivante');
  const again = await view('dan', g.id);
  if (again.cases[0].proposal_id !== v.cases[0].proposal_id) throw new Error('résultat instable');
  // Les propositions rejetées restent consultables, avec leurs auteurs, une fois le résultat connu.
  if (v.proposals.filter((p) => p.position === 1).length !== 4 || v.proposals.some((p) => p.position === 1 && p.author === null)) throw new Error('rejetées indisponibles');
  for (let pos = 2; pos <= 4; pos++) {
    v = await playRound(g, team, pos);
    if (pos < 4 && v.position !== pos + 1) throw new Error(`pas de case ${pos + 1}`);
  }
  if (v.status !== 'finished' || v.cases.length !== 4 || v.ended_reason !== 'completed' || v.my_action !== 'done') throw new Error(JSON.stringify({ s: v.status, c: v.cases.length }));
  const n = (await raw('select count(*)::int n from impro_results where game_id = $1', [g.id]))[0].n;
  if (n !== 4) throw new Error(`${n} résultats`);
  // L'auteur d'une case retenue dessine encore au tour suivant (bob a gagné la case 1 et a pu dessiner la 2).
  if ((await raw('select count(*)::int n from impro_proposals where game_id = $1 and author_id = $2', [g.id, users.bob]))[0].n !== 4) throw new Error('bob exclu');
  const f = await raw('select extract(epoch from (expires_at - finished_at))::int s from impro_games where id = $1', [g.id]);
  if (f[0].s !== 48 * 3600) throw new Error(`suppression dans ${f[0].s}s`);
});
for (const total of [8, 16]) {
  await check(`async: partie de ${total} cases`, async () => {
    const g = await lobby('async', 'alice', ['bob', 'chloe'], { total });
    let v;
    for (let pos = 1; pos <= total; pos++) v = await playRound(g, ['alice', 'bob', 'chloe'], pos);
    if (v.status !== 'finished' || v.cases.length !== total) throw new Error(`${v.status} ${v.cases.length}`);
  });
}

// ───────────── Sécurité des envois et des votes ─────────────
await check('double envoi, rejeu, dessin d\'autrui, chemin invalide', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe']);
  const sub = crypto.randomUUID();
  const path = await upload('alice', g, sub);
  await rpc('alice', 'impro_submit_proposal', [g.id, 1, sub, path]);
  const dup = await rpc('alice', 'impro_submit_proposal', [g.id, 1, sub, path]);
  if (dup.outcome !== 'duplicate') throw new Error('rejeu non idempotent');
  await expectErr('ALREADY_SUBMITTED', async () => { const s = crypto.randomUUID(); await rpc('alice', 'impro_submit_proposal', [g.id, 1, s, await upload('alice', g, s)]); });
  await expectErr('INVALID_SUBMISSION', () => rpc('bob', 'impro_submit_proposal', [g.id, 1, sub, path]));
  await expectErr('INVALID_IMAGE', () => rpc('bob', 'impro_submit_proposal', [g.id, 1, crypto.randomUUID(), path]));
  await expectErr('IMAGE_MISSING', () => rpc('bob', 'impro_submit_proposal', [g.id, 1, ...(() => { const s = crypto.randomUUID(); return [s, `${users.bob}/${g.id}/${s}.png`]; })()]));
  await expectErr('STALE_POSITION', async () => { const s = crypto.randomUUID(); await rpc('bob', 'impro_submit_proposal', [g.id, 2, s, await upload('bob', g, s)]); });
  await expectErr('row-level security', () => as(users.bob, `insert into storage.objects(bucket_id, name, owner, metadata) values ('impro', $1, $2, '{"size":1000,"mimetype":"image/png"}')`, [`${users.alice}/${g.id}/${crypto.randomUUID()}.png`, users.bob]));
  await expectErr('INVALID_IMAGE', async () => {
    const s = crypto.randomUUID(); const p = `${users.bob}/${g.id}/${s}.png`;
    await as(users.bob, `insert into storage.objects(bucket_id, name, owner, metadata) values ('impro', $1, $2, '{"size":9999999,"mimetype":"image/png"}')`, [p, users.bob]);
    await rpc('bob', 'impro_submit_proposal', [g.id, 1, s, p]);
  });
});
await check('vote: pas pour soi, un seul, seulement une proposition révélée, seulement pendant le vote', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe']);
  await submit('alice', g, 1); await submit('bob', g, 1);
  await expectErr('PHASE_CLOSED', async () => rpc('alice', 'impro_vote', [g.id, 1, await pid(g, 1, 'bob')]));
  await submit('chloe', g, 1);
  await expectErr('OWN_PROPOSAL', () => vote('alice', g, 1, 'alice'));
  await expectErr('INVALID_PROPOSAL', () => rpc('alice', 'impro_vote', [g.id, 1, crypto.randomUUID()]));
  await expectErr('GAME_NOT_FOUND', async () => rpc('zoe', 'impro_vote', [g.id, 1, await pid(g, 1, 'bob')]));
  await expectErr('OWN_PROPOSAL', () => db.query('insert into impro_votes(game_id, position, voter_id, proposal_id) select $1, 1, $2, id from impro_proposals where game_id = $1 and author_id = $2', [g.id, users.alice]));
  await vote('alice', g, 1, 'bob');
  if ((await vote('alice', g, 1, 'bob')).outcome !== 'duplicate') throw new Error('rejeu non idempotent');
  await expectErr('ALREADY_VOTED', () => vote('alice', g, 1, 'chloe'));
  await expectErr('STALE_POSITION', async () => rpc('bob', 'impro_vote', [g.id, 2, await pid(g, 1, 'chloe')]));
  await expectErr('immuable', () => db.query("update impro_votes set proposal_id = proposal_id where game_id = $1", [g.id]).catch((e) => { throw new Error(/forbid|immuable|modif/i.test(e.message) ? 'immuable' : e.message); }));
});
await check('votes secrets: ni résultat ni décompte détaillé avant la clôture', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe']);
  for (const n of ['alice', 'bob', 'chloe']) await submit(n, g, 1);
  await vote('alice', g, 1, 'bob');
  for (const n of ['alice', 'bob', 'chloe', 'zoe']) {
    if (n === 'zoe') continue;
    const v = await view(n, g.id);
    if (v.proposals.some((p) => p.votes !== null || p.selected !== null) || v.cases.length) throw new Error(`${n} voit le scrutin`);
    if (v.counts.voted !== 1) throw new Error('décompte attendu: nombre de votes seulement');
  }
});

// ───────────── Résultats: égalité, secours, cas limites ─────────────
await check('égalité entre deux propositions: pile ou face côté serveur, enregistré une seule fois', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe', 'dan']);
  for (const n of ['alice', 'bob', 'chloe', 'dan']) await submit(n, g, 1);
  await vote('alice', g, 1, 'bob'); await vote('bob', g, 1, 'alice'); await vote('chloe', g, 1, 'alice'); await vote('dan', g, 1, 'bob');
  const v = await view('alice', g.id);
  const c = v.cases[0];
  if (c.method !== 'coin' || c.votes !== 2 || c.coin.reason !== 'tie' || c.coin.finalists.length !== 2 || !c.coin.finalists.includes(c.label)) throw new Error(JSON.stringify(c));
  if (![await pid(g, 1, 'alice'), await pid(g, 1, 'bob')].includes(c.proposal_id)) throw new Error('vainqueur hors des ex æquo');
  for (let i = 0; i < 5; i++) if ((await view('dan', g.id)).cases[0].proposal_id !== c.proposal_id) throw new Error('résultat variable');
  await expectErr('IMMUTABLE', () => db.query('update impro_results set proposal_id = proposal_id').catch((e) => { throw new Error(/forbid|immuable|modif/i.test(e.message) ? 'IMMUTABLE' : e.message); }));
});
await check('aucun vote à l\'échéance: pile ou face entre toutes les propositions (plus de secours A), exécuté par le serveur sans client', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe']);
  for (const n of ['alice', 'bob', 'chloe']) await submit(n, g, 1);
  await backdate(g, { deadline: true });
  if (await cron() < 1) throw new Error('la tâche planifiée n\'a rien fait');
  const v = await view('alice', g.id);
  const c = v.cases[0];
  if (c.method !== 'coin' || c.coin.reason !== 'no_votes' || c.coin.finalists.join() !== 'A,B,C' || !'ABC'.includes(c.label) || c.votes !== 0 || v.position !== 2) throw new Error(JSON.stringify(v.cases));
});
await check('vote partiel à l\'échéance: la majorité des votes exprimés l\'emporte', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe', 'dan']);
  for (const n of ['alice', 'bob', 'chloe', 'dan']) await submit(n, g, 1);
  await vote('alice', g, 1, 'dan');
  await backdate(g, { deadline: true });
  const v = await view('bob', g.id);
  if (v.cases[0].method !== 'majority' || v.cases[0].proposal_id !== (await pid(g, 1, 'dan'))) throw new Error(JSON.stringify(v.cases));
});
await check('une seule proposition: retenue d\'office, jamais de case vide', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe']);
  await submit('bob', g, 1);
  await backdate(g, { deadline: true });
  const v = await view('alice', g.id);
  if (v.cases[0]?.method !== 'sole' || v.cases[0].proposal_id !== (await pid(g, 1, 'bob')) || v.position !== 2 || v.status !== 'drawing') throw new Error(JSON.stringify(v));
});
await check('aucune proposition: case rejouée, puis partie abandonnée sans case vide', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe']);
  await backdate(g, { deadline: true });
  let v = await view('alice', g.id);
  if (v.position !== 1 || v.status !== 'drawing' || v.cases.length || !(v.seconds_left > 80000)) throw new Error(JSON.stringify(v));
  await backdate(g, { deadline: true });
  v = await view('alice', g.id);
  if (v.status !== 'abandoned' || v.ended_reason !== 'inactive' || v.cases.length) throw new Error(JSON.stringify(v));
  if ((await raw('select count(*)::int n from impro_results where game_id = $1', [g.id]))[0].n) throw new Error('case vide enregistrée');
});
await check('envoi à la fin du délai: refusé proprement, la partie avance (vote à trois dessins, pile ou face à deux)', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe', 'dan']);
  await submit('alice', g, 1); await submit('bob', g, 1); await submit('chloe', g, 1);
  await backdate(g, { deadline: true });
  await expectErr('PHASE_CLOSED', () => submit('dan', g, 1));
  const v = await view('dan', g.id);
  if (v.status !== 'voting' || v.proposals.length !== 3) throw new Error(v.status);
  const h = await lobby('async', 'alice', ['bob', 'chloe']);
  await submit('alice', h, 1); await submit('bob', h, 1);
  await backdate(h, { deadline: true });
  await expectErr('STALE_POSITION', () => submit('chloe', h, 1));
  const w = await view('chloe', h.id);
  if (w.status !== 'drawing' || w.position !== 2 || w.cases[0].method !== 'coin') throw new Error(`${w.status} ${w.position}`);
});
await check('joueur absent: ne bloque pas la partie, devient absent après deux tours', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe', 'dan']);
  const three = ['alice', 'bob', 'chloe'];
  // dan n'ouvre jamais l'application: chaque étape se clôt à l'échéance.
  const absentRound = async (pos) => {
    for (const n of three) await submit(n, g, pos);
    await backdate(g, { deadline: true });
    for (let i = 0; i < 3; i++) await vote(three[i], g, pos, three[(i + 1) % 3]);
    await backdate(g, { deadline: true });
  };
  await absentRound(1);
  let v = await view('alice', g.id);
  if (v.position !== 2) throw new Error(`bloquée à ${v.status} ${v.position}`);
  await absentRound(2);
  v = await view('alice', g.id);
  if (v.players.find((p) => p.seat === 4).status !== 'left') throw new Error('dan toujours actif');
  v = await playRound(g, three, 3);
  if (v.position !== 4 || v.status !== 'drawing') throw new Error(`pas d'avance automatique: ${v.position} ${v.status}`);
  // Un joueur parti revoit la partie (historique, exports) mais n'agit plus.
  if ((await view('dan', g.id)).my_action !== 'watch') throw new Error('dan peut encore agir');
  await expectErr('row-level security', () => submit('dan', g, 4));
  await expectErr('GAME_NOT_OPEN', () => join('dan', g));
});
await check('joueur qui quitte en cours de dessin: les autres avancent sans lui', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe', 'dan']);
  await submit('alice', g, 1); await submit('bob', g, 1); await submit('chloe', g, 1);
  await rpc('dan', 'impro_leave', [g.id]);
  const v = await view('alice', g.id);
  if (v.status !== 'voting' || v.counts.players !== 3) throw new Error(JSON.stringify(v.counts));
  await rpc('dan', 'impro_leave', [g.id]);
});
await check('moins de deux joueurs actifs: partie abandonnée (async)', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe']);
  await rpc('bob', 'impro_leave', [g.id]);
  await rpc('chloe', 'impro_leave', [g.id]);
  const v = await view('alice', g.id);
  if (v.status !== 'abandoned' || v.ended_reason !== 'no_players') throw new Error(JSON.stringify(v));
});
await check('lobby async expiré: abandon (trop peu de joueurs) ou lancement automatique', async () => {
  const a = await create('alice', 'async', { max: 6 });
  await backdate(a, { deadline: true });
  const va = await view('alice', a.id);
  if (va.status !== 'abandoned' || va.ended_reason !== 'not_enough_players') throw new Error(JSON.stringify(va));
  const b = await create('alice', 'async', { max: 6 });
  await join('bob', b);
  await backdate(b, { deadline: true });
  if ((await view('alice', b.id)).status !== 'drawing') throw new Error('lancement automatique manquant');
});
await check('partie abandonnée après 7 jours sans activité (tâche planifiée)', async () => {
  const a = await lobby('async', 'alice', ['bob', 'chloe']);
  const l = await create('dan', 'live');
  await backdate(a, { activityDays: 8 }); await backdate(l, { activityDays: 8 });
  await cron();
  for (const [u, g] of [['alice', a], ['dan', l]]) {
    const v = await view(u, g.id);
    if (v.status !== 'abandoned' || v.ended_reason !== 'inactive' || !v.expires_at) throw new Error(JSON.stringify(v.status));
  }
  const fresh = await lobby('async', 'eve', ['fay', 'bob']);
  await backdate(fresh, { activityDays: 6 });
  if ((await view('eve', fresh.id)).status === 'abandoned') throw new Error('abandon prématuré');
});
await check('transitions illégales refusées par la base', async () => {
  const g = await create('alice', 'live');
  await expectErr('ILLEGAL_TRANSITION', () => db.query("update impro_games set status = 'voting' where id = $1", [g.id]));
  await rpc('alice', 'impro_cancel', [g.id]);
  await expectErr('ILLEGAL_TRANSITION', () => db.query("update impro_games set status = 'drawing' where id = $1", [g.id]));
});

// ───────────── Mode Live: régie, écran de diffusion ─────────────
await check('live: partie complète pilotée par l\'animateur, étapes, résultat caché puis dévoilé', async () => {
  const g = await lobby('live', 'alice', ['bob', 'chloe'], { total: 2 });
  await expectErr('GAME_NOT_FOUND', () => rpc('bob', 'impro_host_step', [g.id, 'lobby']));
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  let v = await view('bob', g.id);
  if (v.status !== 'drawing' || v.position !== 1) throw new Error(v.status);
  for (const n of ['alice', 'bob', 'chloe']) await submit(n, g, 1);
  v = await view('alice', g.id);
  if (v.status !== 'drawing' || v.counts.submitted !== 3) throw new Error('le live ne doit jamais avancer seul');
  await expectErr('PHASE_CLOSED', () => vote('alice', g, 1, 'bob'));
  await rpc('alice', 'impro_host_step', [g.id, 'drawing', 1]);
  await expectErr('STALE_STEP', () => rpc('alice', 'impro_host_step', [g.id, 'drawing', 1]));
  v = await view('bob', g.id);
  if (v.status !== 'reveal' || v.proposals.length !== 3 || v.proposals.some((p) => p.author !== null)) throw new Error('révélation incorrecte');
  await expectErr('PHASE_CLOSED', () => vote('bob', g, 1, 'chloe'));
  await rpc('alice', 'impro_host_step', [g.id, 'reveal']);
  await vote('alice', g, 1, 'bob'); await vote('bob', g, 1, 'chloe'); await vote('chloe', g, 1, 'bob');
  v = await view('alice', g.id);
  if (v.status !== 'voting' || v.counts.voted !== 3) throw new Error('le vote ne doit pas se clore seul en live');
  await rpc('alice', 'impro_host_step', [g.id, 'voting']);
  v = await view('chloe', g.id);
  if (v.step !== 'result_hidden' || v.cases.length || v.proposals.some((p) => p.votes !== null || p.selected !== null || p.author !== null)) throw new Error('résultat divulgué avant la révélation');
  await rpc('alice', 'impro_host_step', [g.id, 'result_hidden']);
  v = await view('chloe', g.id);
  if (v.step !== 'result' || v.cases.length !== 1 || v.cases[0].votes !== 2 || v.cases[0].proposal_id !== (await pid(g, 1, 'bob'))) throw new Error(JSON.stringify(v.cases));
  await rpc('alice', 'impro_host_step', [g.id, 'result']);
  v = await view('chloe', g.id);
  if (v.position !== 2 || v.status !== 'drawing') throw new Error(v.status);
  for (const n of ['alice', 'bob', 'chloe']) await submit(n, g, 2);
  for (const s of ['drawing', 'reveal', 'voting', 'result_hidden', 'result']) await (s === 'reveal' ? (async () => { await rpc('alice', 'impro_host_step', [g.id, s]); for (const [a, b] of [['alice', 'chloe'], ['bob', 'chloe'], ['chloe', 'alice']]) await vote(a, g, 2, b); })() : rpc('alice', 'impro_host_step', [g.id, s]));
  v = await view('bob', g.id);
  if (v.status !== 'finished' || v.cases.length !== 2 || !v.expires_at) throw new Error(JSON.stringify({ s: v.status, c: v.cases.length }));
  await expectErr('ILLEGAL_PHASE', () => rpc('alice', 'impro_host_step', [g.id, 'finished']));
});
await check('live: animateur non joueur ni votant; les joueurs gardent chacun une voix', async () => {
  const g = await create('alice', 'live', { plays: false, total: 2 });
  await join('bob', g); await join('chloe', g); await join('dan', g);
  await expectErr('HOST_NOT_PLAYING', () => join('alice', g));
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  await expectErr('row-level security', () => submit('alice', g, 1));
  await expectErr('NOT_A_PLAYER', () => rpc('alice', 'impro_submit_proposal', [g.id, 1, ...(() => { const s = crypto.randomUUID(); return [s, `${users.alice}/${g.id}/${s}.png`]; })()]));
  await submit('bob', g, 1); await submit('chloe', g, 1); await submit('dan', g, 1);
  await rpc('alice', 'impro_host_step', [g.id, 'drawing']);
  await rpc('alice', 'impro_host_step', [g.id, 'reveal']);
  await expectErr('NOT_A_PLAYER', () => vote('alice', g, 1, 'bob'));
  const v = await view('alice', g.id);
  if (v.my_action !== 'watch' || v.players.length !== 3 || !v.is_host) throw new Error(JSON.stringify(v.my_action));
  await vote('bob', g, 1, 'chloe'); await vote('chloe', g, 1, 'bob'); await vote('dan', g, 1, 'bob');
  await rpc('alice', 'impro_host_step', [g.id, 'voting']);
  if ((await view('alice', g.id)).counts.voted !== 3) throw new Error('3 voix attendues');
});
await check('live: le minuteur borne les envois sans changer d\'étape; reconnexion et rechargement', async () => {
  const g = await lobby('live', 'alice', ['bob', 'chloe'], { draw: 60 });
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  await submit('bob', g, 1);
  await db.exec('alter table impro_games disable trigger impro_games_guard');
  await db.query("update impro_games set deadline_at = now() - interval '10 seconds' where id = $1", [g.id]);
  await db.exec('alter table impro_games enable trigger impro_games_guard');
  await expectErr('PHASE_CLOSED', () => submit('chloe', g, 1));
  let v = await view('chloe', g.id);
  if (v.status !== 'drawing' || v.seconds_left !== 0) throw new Error('le temps écoulé ne doit pas changer d\'étape');
  const before = (await view('bob', g.id)).rev;
  v = await view('bob', g.id);
  if (v.my_action !== 'wait' || !v.my_proposal || v.rev !== before) throw new Error('reconnexion: état non retrouvé');
  const host = await view('alice', g.id);
  if (host.counts.submitted !== 1 || host.players.filter((p) => p.done).length !== 1) throw new Error('régie rechargée: état incorrect');
  await rpc('alice', 'impro_host_step', [g.id, 'drawing']);
  if ((await view('alice', g.id)).status !== 'result_hidden' && (await view('alice', g.id)).status !== 'result') throw new Error('une seule proposition: retenue d\'office');
});
await check('live: la révélation avec zéro proposition rejoue la case', async () => {
  const g = await lobby('live', 'alice', ['bob'], { total: 2 });
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  await rpc('alice', 'impro_host_step', [g.id, 'drawing']);
  const v = await view('alice', g.id);
  if (v.status !== 'drawing' || v.position !== 1 || v.cases.length) throw new Error(v.status);
});
await check('live: lancement refusé sans assez de joueurs; annulation par l\'animateur', async () => {
  const g = await create('alice', 'live', { plays: true });
  await expectErr('NOT_ENOUGH_PLAYERS', () => rpc('alice', 'impro_host_step', [g.id, 'lobby']));
  await join('bob', g);
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  await expectErr('NOT_LIVE', async () => { const a = await lobby('async', 'chloe', ['dan', 'eve']); await rpc('chloe', 'impro_host_step', [a.id, 'drawing']); });
  const c = await rpc('alice', 'impro_cancel', [g.id]);
  if (c.game.status !== 'abandoned' || !c.game.expires_at) throw new Error(JSON.stringify(c.game));
});
await check('live: joueur retardataire accepté en cours de partie, une place par joueur', async () => {
  const g = await create('alice', 'live', { max: 3 });
  await join('bob', g);
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  await join('chloe', g);
  await expectErr('GAME_FULL', () => join('dan', g));
  await rpc('chloe', 'impro_leave', [g.id]);
  await join('dan', g);
  await expectErr('GAME_FULL', () => join('chloe', g));
});
await check('écran de diffusion: lecture publique seule, aucune donnée privée ni commande', async () => {
  const g = await lobby('live', 'alice', ['bob', 'chloe', 'dan'], { total: 2 });
  await expectErr('GAME_NOT_FOUND', () => rpc('zoe', 'impro_display_join', [g.token]));
  await expectErr('GAME_NOT_FOUND', () => rpc('zoe', 'impro_get_display', [g.id]));
  const hv = await view('alice', g.id);
  if (hv.display_token !== g.display || (await view('bob', g.id)).display_token !== null) throw new Error('jeton d\'affichage exposé aux joueurs');
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  const d = await rpc('zoe', 'impro_display_join', [g.display]);
  if (d.role !== 'display' || d.display_token !== null || d.my_proposal !== null || d.is_host || d.is_player || d.my_action !== 'watch') throw new Error(JSON.stringify(d.role));
  await expectErr('GAME_NOT_FOUND', () => rpc('zoe', 'impro_host_step', [g.id, 'drawing']));
  await expectErr('GAME_NOT_FOUND', () => rpc('zoe', 'impro_cancel', [g.id]));
  await expectErr('row-level security', () => submit('zoe', g, 1));
  await submit('bob', g, 1); await submit('chloe', g, 1); await submit('dan', g, 1);
  await rpc('alice', 'impro_host_step', [g.id, 'drawing']); await rpc('alice', 'impro_host_step', [g.id, 'reveal']);
  await expectErr('NOT_A_PLAYER', () => vote('zoe', g, 1, 'bob'));
  let p = await rpc('zoe', 'impro_get_display', [g.id]);
  if (p.proposals.length !== 3 || p.proposals.some((x) => x.mine || x.author !== null)) throw new Error('écran: propositions incorrectes');
  // Le jeton d'invitation ne donne pas accès à l'affichage (ni l'inverse à la régie).
  await expectErr('GAME_NOT_FOUND', () => rpc('eve', 'impro_display_join', [g.token]));
  // Même un écran n'apprend jamais le résultat avant sa révélation.
  await vote('bob', g, 1, 'chloe'); await vote('chloe', g, 1, 'chloe').catch(() => undefined);
  p = await rpc('zoe', 'impro_get_display', [g.id]);
  if (p.cases.length || p.proposals.some((x) => x.votes !== null)) throw new Error('écran: scrutin divulgué');
});
await check('écran de diffusion: nombre d\'écrans borné', async () => {
  const g = await create('alice', 'live');
  const extras = [];
  for (let i = 0; i < 20; i++) { const [{ id }] = (await db.query('insert into auth.users default values returning id')).rows; extras.push(id); }
  for (const id of extras) await db.query('insert into impro_viewers(game_id, user_id) values ($1, $2)', [g.id, id]);
  await expectErr('TOO_MANY_VIEWERS', () => rpc('zoe', 'impro_display_join', [g.display]));
});

// ───────────── Stockage: lecture et dépôt ─────────────
await check('stockage: pas de lecture prématurée, lecture après révélation, dépôt réservé aux joueurs en phase de dessin', async () => {
  const g = await lobby('live', 'alice', ['bob', 'chloe'], { total: 2 });
  await expectErr('row-level security', () => as(users.zoe, `insert into storage.objects(bucket_id, name, owner, metadata) values ('impro', $1, $2, '{"size":1000,"mimetype":"image/png"}')`, [`${users.zoe}/${g.id}/${crypto.randomUUID()}.png`, users.zoe]));
  await expectErr('row-level security', () => upload('bob', g, crypto.randomUUID()));
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  await submit('alice', g, 1); await submit('bob', g, 1);
  const names = async (u) => (await as(users[u], "select name from storage.objects where bucket_id = 'impro' and name like $1", [`%/${g.id}/%`])).map((r) => r.name);
  const seen = [(await names('bob')).length, (await names('chloe')).length, (await names('zoe')).length];
  if (seen.join() !== '1,0,0') throw new Error(`lecture prématurée: ${seen}`);
  await rpc('alice', 'impro_host_step', [g.id, 'drawing']);
  if ((await names('chloe')).length !== 2) throw new Error('propositions révélées illisibles');
  if ((await names('zoe')).length !== 0) throw new Error('tiers lit les images');
  const d = await rpc('zoe', 'impro_display_join', [g.display]);
  if ((await names('zoe')).length !== 2 || !d) throw new Error('l\'écran ne lit pas les propositions révélées');
  await expectErr('row-level security', () => upload('chloe', g, crypto.randomUUID()));
  await expectErr('row-level security', () => as(users.bob, "update storage.objects set name = name || 'x' where bucket_id = 'impro'").then((r) => { if (!r.length) throw new Error('row-level security'); }));
  await as(users.bob, "delete from storage.objects where bucket_id = 'impro'");
  if ((await raw("select count(*)::int n from storage.objects where bucket_id = 'impro' and name like $1", [`${users.alice}/${g.id}/%`]))[0].n !== 1) throw new Error('un client a supprimé un dessin d\'autrui');
});

// ───────────── Mes parties, listes, stockage ─────────────
await check('mes parties: parties jouées ou animées, jamais celles des autres', async () => {
  for (const u of ['alice', 'zoe']) {
    const rows = (await as(users[u], 'select * from impro_my_games()')).map((r) => r.impro_my_games);
    for (const r of rows) {
      const ok = await raw('select 1 from impro_games g where g.id = $1 and (g.host_id = $2 or exists (select 1 from impro_players p where p.game_id = g.id and p.user_id = $2))', [r.id, users[u]]);
      if (!ok.length) throw new Error(`${u} voit la partie d'un autre`);
    }
    if (u === 'alice' && !rows.length) throw new Error('liste vide');
  }
});
await check('stockage: un seul bucket, privé', async () => {
  const b = await raw("select id, public from storage.buckets order by id");
  if (b.length !== 1 || b[0].id !== 'impro' || b[0].public !== false) throw new Error(JSON.stringify(b));
});

// ───────────── Chantier B: chronomètre de la régie, lecture par révision ─────────────
const timer = (u, g, action, s = null) => rpc(u, 'impro_host_timer', [g.id, action, s]);
await check('régie: pause, reprise et temps ajouté; un chronomètre écoulé ne change pas d\'étape', async () => {
  const g = await lobby('live', 'alice', ['bob', 'chloe'], { draw: 120 });
  await expectErr('ILLEGAL_PHASE', () => timer('alice', g, 'pause'));
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  await expectErr('GAME_NOT_FOUND', () => timer('bob', g, 'pause'));
  await expectErr('INVALID_CONFIG', () => timer('alice', g, 'add', 5));
  await expectErr('INVALID_CONFIG', () => timer('alice', g, 'zzz'));
  let v = (await timer('alice', g, 'pause')).game;
  const frozen = v.seconds_left;
  if (!v.paused || v.deadline_at !== null || !(frozen > 100 && frozen <= 120)) throw new Error(JSON.stringify([v.paused, v.seconds_left]));
  await timer('alice', g, 'pause');
  v = (await timer('alice', g, 'add', 30)).game;
  if (v.seconds_left !== frozen + 30) throw new Error(`pause + 30 s: ${v.seconds_left}`);
  await submit('bob', g, 1);
  v = (await timer('alice', g, 'resume')).game;
  if (v.paused || !v.deadline_at || Math.abs(v.seconds_left - (frozen + 30)) > 3) throw new Error(`reprise: ${v.seconds_left}`);
  await backdate(g, { deadline: true });
  await expectErr('PHASE_CLOSED', () => submit('chloe', g, 1));
  v = (await timer('alice', g, 'add', 60)).game;
  if (v.status !== 'drawing' || !(v.seconds_left > 55 && v.seconds_left <= 60)) throw new Error(`temps écoulé rouvert: ${v.seconds_left}`);
  await submit('chloe', g, 1); await submit('alice', g, 1);
  v = (await timer('alice', g, 'add', 60)).game;
  if (!(v.seconds_left > 110)) throw new Error('le temps doit s\'ajouter à ce qui reste');
  await rpc('alice', 'impro_host_step', [g.id, 'drawing']);
  await rpc('alice', 'impro_host_step', [g.id, 'reveal']);
  await timer('alice', g, 'pause');
  await timer('alice', g, 'resume');
  await expectErr('NOT_LIVE', async () => { const a = await lobby('async', 'dan', ['eve', 'fay']); await timer('dan', a, 'pause'); });
});
await check('lecture par révision: renvoie la vue si elle a changé, sinon seulement l\'horloge', async () => {
  const g = await lobby('live', 'alice', ['bob', 'chloe'], { total: 2 });
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  const a = await rpc('bob', 'impro_poll', [g.id, null, false]);
  const same = await rpc('bob', 'impro_poll', [g.id, a.rev, false]);
  if (same.unchanged !== true || same.rev !== a.rev || !same.server_now || 'players' in same) throw new Error(JSON.stringify(same));
  await submit('chloe', g, 1);
  const b = await rpc('bob', 'impro_poll', [g.id, a.rev, false]);
  if (b.unchanged || b.rev <= a.rev || b.counts.submitted !== 1) throw new Error('changement non détecté');
  await expectErr('GAME_NOT_FOUND', () => rpc('zoe', 'impro_poll', [g.id, null, false]));
  await expectErr('GAME_NOT_FOUND', () => rpc('bob', 'impro_poll', [g.id, null, true]));
  await rpc('zoe', 'impro_display_join', [g.display]);
  const d = await rpc('zoe', 'impro_poll', [g.id, null, true]);
  if (d.role !== 'display' || d.display_token !== null || d.my_proposal !== null) throw new Error('vue publique incorrecte');
});

// ───────────── Chantier C: cycle de vie des dessins ─────────────
/** Partie async de 2 cases entièrement jouée (3 joueurs), puis date de suppression ramenée à `hours` heures d'ici (négatif: déjà passée). */
const finished = async (hostName, others, hours = -1) => {
  const g = await lobby('async', hostName, others, { total: 2 });
  for (let pos = 1; pos <= 2; pos++) await playRound(g, [hostName, ...others], pos);
  await db.exec('alter table impro_games disable trigger impro_games_guard');
  await db.query("update impro_games set expires_at = now() + make_interval(hours => $2) where id = $1", [g.id, hours]);
  await db.exec('alter table impro_games enable trigger impro_games_guard');
  return g;
};
const purge = async () => (await db.query('select public.impro_purge_due() r')).rows[0].r;
const queued = async (bucket = 'impro') => (await db.query("select path, reason, deleted_at from storage_deletions where bucket = $1", [bucket])).rows;
const gameRows = async (g, t) => (await db.query(`select count(*)::int n from ${t} where game_id = $1`, [g.id])).rows[0].n;

let lc1, lc2;
await check('purge désarmée: rien n\'est supprimé tant qu\'elle n\'est pas armée ', async () => {
  lc1 = await finished('alice', ['bob', 'chloe']);
  const r = await purge();
  if (r.enabled !== false || r.purged !== 0) throw new Error(JSON.stringify(r));
  if ((await gameRows(lc1, 'impro_proposals')) !== 6 || (await queued()).length) throw new Error('suppression malgré la purge désarmée');
  if ((await db.query('select impro_queue_orphans() n')).rows[0].n !== 0) throw new Error('orphelins mis en file hors armement');
});
await check('purge armée: fichiers mis en file, lignes graphiques supprimées, partie et joueurs conservés', async () => {
  await db.query('select enable_expiry_purge(true)');
  await db.query("insert into storage_deletions(bucket, path, reason) values ('autre', 'u/g/autre.png', 'orphan'), ('divers', 'u/x.png', 'expiry')");
  const before = (await queued('autre')).length + (await queued('divers')).length;
  const mine = (await db.query('select image_path from impro_proposals where game_id = $1', [lc1.id])).rows.map((r) => r.image_path).sort();
  const r = await purge();
  if (r.purged < 1 || r.errors !== 0) throw new Error(JSON.stringify(r));
  const q = await queued();
  if (JSON.stringify(q.map((x) => x.path).sort()) !== JSON.stringify(mine) || q.some((x) => x.reason !== 'expiry' || x.deleted_at)) throw new Error(`file: ${q.length} / ${mine.length}`);
  for (const t of ['impro_proposals', 'impro_votes', 'impro_results']) if (await gameRows(lc1, t)) throw new Error(`${t} non vide`);
  const [g] = (await db.query('select status, purged_at, stats from impro_games where id = $1', [lc1.id])).rows;
  if (g.status !== 'expired' || !g.purged_at || g.stats.proposals !== 6 || g.stats.cases !== 2 || g.stats.players !== 3) throw new Error(JSON.stringify(g));
  if ((await gameRows(lc1, 'impro_players')) !== 3) throw new Error('joueurs supprimés');
  if ((await queued('autre')).length + (await queued('divers')).length !== before) throw new Error('le nettoyage a touché un autre bucket');
  const v = await view('alice', lc1.id);
  if (v.status !== 'expired' || v.proposals.length || v.cases.length || v.my_proposal) throw new Error('la vue expose encore des dessins');
});
await check('après suppression: plus aucune lecture possible, même du propriétaire, ni dépôt, ni liste', async () => {
  const mineFiles = async (u) => (await as(users[u], "select name from storage.objects where bucket_id = 'impro' and name like $1", [`%/${lc1.id}/%`])).length;
  // Les fichiers existent encore dans ce faux Storage (c'est l'Edge Function qui les retire): l'API ne doit déjà plus les servir.
  if ((await raw("select count(*)::int n from storage.objects where bucket_id = 'impro' and name like $1", [`%/${lc1.id}/%`]))[0].n !== 6) throw new Error('fichiers de test absents');
  for (const u of ['alice', 'bob', 'chloe']) if (await mineFiles(u)) throw new Error(`${u} lit encore ses fichiers`);
  await expectErr('row-level security', () => upload('bob', lc1, crypto.randomUUID()));
  const mg = (await as(users.alice, 'select * from impro_my_games()')).map((r) => r.impro_my_games.id);
  if (mg.includes(lc1.id)) throw new Error('partie purgée toujours listée');
  await expectErr('row-level security', () => submit('alice', lc1, 2));
});
await check('idempotence: relancer la purge ne refait rien et ne duplique rien', async () => {
  const n = (await queued()).length;
  const r = await purge();
  if (r.purged !== 0 || r.errors !== 0 || (await queued()).length !== n) throw new Error(JSON.stringify(r));
  if ((await db.query("select count(*)::int n from purge_log where kind = 'expiry' and status = 'ok' and game_id = $1", [lc1.id])).rows[0].n !== 1) throw new Error('journal dupliqué');
});
await check('reprise après échec: la partie en échec reste intacte puis est purgée au passage suivant', async () => {
  lc2 = await finished('dan', ['eve', 'fay']);
  await db.exec('create function public.impro_boom() returns trigger language plpgsql as $$ begin raise exception \'PANNE_TEST\'; end $$; create trigger impro_boom before delete on impro_votes for each row execute function public.impro_boom()');
  const n = (await queued()).length;
  const r = await purge();
  if (r.errors !== 1 || r.purged !== 0) throw new Error(JSON.stringify(r));
  const [g] = (await db.query('select status, purged_at from impro_games where id = $1', [lc2.id])).rows;
  if (g.status !== 'finished' || g.purged_at || (await gameRows(lc2, 'impro_proposals')) !== 6 || (await queued()).length !== n) throw new Error('état partiellement modifié');
  const [log] = (await db.query("select error from purge_log where kind = 'expiry' and status = 'error' order by created_at desc limit 1")).rows;
  if (!/PANNE_TEST/.test(log?.error ?? '')) throw new Error('échec non journalisé');
  await db.exec('drop trigger impro_boom on impro_votes; drop function public.impro_boom()');
  const again = await purge();
  if (again.purged !== 1 || again.errors !== 0 || (await queued()).length !== n + 6) throw new Error(JSON.stringify(again));
});
await check('file de suppression: la tâche Storage existante réclame, supprime et confirme les fichiers Cases Impro', async () => {
  const claimed = (await db.query('select * from claim_storage_deletions(500)')).rows;
  const mine = claimed.filter((c) => c.bucket === 'impro');
  if (mine.length !== 12) throw new Error(`${mine.length} fichiers réclamés (12 attendus)`);
  if (!claimed.some((c) => c.bucket === 'autre') || !claimed.some((c) => c.bucket === 'divers')) throw new Error('la file des autres jeux a changé');
  // Équivalent de l'Edge Function `purge`: retrait du Storage puis confirmation.
  await db.query("delete from storage.objects where bucket_id = 'impro' and name = any($1)", [mine.map((m) => m.path)]);
  await db.query('select complete_storage_deletions($1)', [mine.map((m) => m.id)]);
  if ((await db.query("select count(*)::int n from storage.objects where bucket_id = 'impro' and name like any($1)", [[`%/${lc1.id}/%`, `%/${lc2.id}/%`]])).rows[0].n !== 0) throw new Error('fichiers présents');
  if ((await db.query("select count(*)::int n from storage_deletions where bucket in ('autre', 'divers') and deleted_at is not null")).rows[0].n !== 0) throw new Error('un autre jeu a été marqué supprimé');
  if ((await db.query('select count(*)::int n from claim_storage_deletions(500) where bucket = \'impro\'')).rows[0].n !== 0) throw new Error('fichiers réclamés deux fois');
});
await check('orphelins: seuls les fichiers Cases Impro jamais rattachés à une proposition, vieux d\'un jour, sont mis en file', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe']);
  const ok = await upload('alice', g, crypto.randomUUID());
  await submit('bob', g, 1);
  const keep = (await raw('select image_path from impro_proposals where game_id = $1', [g.id]))[0].image_path;
  const young = await upload('chloe', g, crypto.randomUUID());
  const old = `${users.alice}/${g.id}/${crypto.randomUUID()}.png`;
  await db.query("insert into storage.objects(bucket_id, name, owner, created_at, metadata) values ('impro', $1, $2, now() - interval '3 days', '{}'), ('impro', $3, $2, now() - interval '3 days', '{}'), ('autre', $4, $2, now() - interval '3 days', '{}')", [old, users.alice, keep, `${users.alice}/x/${crypto.randomUUID()}.png`]);
  const n = (await db.query('select impro_queue_orphans() n')).rows[0].n;
  const paths = (await queued()).filter((q) => q.reason === 'orphan').map((q) => q.path);
  if (n !== 1 || paths.join() !== old) throw new Error(`${n}: ${paths}`);
  if (paths.includes(keep) || paths.includes(young) || paths.includes(ok)) throw new Error('fichier utile mis en file');
  if ((await db.query("select count(*)::int n from storage_deletions where bucket = 'autre' and path like $1", [`${users.alice}/x/%`])).rows[0].n !== 0) throw new Error('autre bucket touché');
});
await check('rappel unique environ 24 h avant la suppression, pour les joueurs abonnés seulement', async () => {
  for (const u of ['alice', 'bob']) await db.query("insert into push_subscriptions(user_id, endpoint, p256dh, auth) values ($1, $2, 'k', 'a')", [users[u], `https://push.example/${u}`]);
  const soon = await finished('alice', ['bob', 'chloe'], 23);
  const later = await finished('alice', ['bob', 'chloe'], 40);
  const empty = await create('alice', 'async', { max: 5 });
  await rpc('alice', 'impro_cancel', [empty.id]);
  await db.exec('alter table impro_games disable trigger impro_games_guard');
  await db.query("update impro_games set expires_at = now() + interval '10 hours' where id = $1", [empty.id]);
  await db.exec('alter table impro_games enable trigger impro_games_guard');
  const n = (await db.query('select impro_enqueue_reminders() n')).rows[0].n;
  if (n !== 1) throw new Error(`${n} parties rappelées (1 attendue)`);
  const rows = (await db.query("select user_id, payload, group_key from notifications where kind = 'impro_expiring'")).rows;
  if (rows.length !== 2 || new Set(rows.map((r) => r.user_id)).size !== 2 || rows.some((r) => r.user_id === users.chloe)) throw new Error(`${rows.length} rappels`);
  if (!rows.every((r) => r.payload.url === `/#/game/${soon.id}` && r.group_key === `impro:${soon.id}:expiring`)) throw new Error(JSON.stringify(rows[0]));
  if ((await db.query('select impro_enqueue_reminders() n')).rows[0].n !== 0) throw new Error('rappel répété');
  const [l] = (await db.query('select reminder_at from impro_games where id = $1', [later.id])).rows;
  if (l.reminder_at) throw new Error('rappel trop tôt');
});
await check('notifications: les types de Cases Impro sont acceptés, un type inconnu reste refusé', async () => {
  for (const k of ['impro_started', 'impro_draw', 'impro_vote', 'impro_survivor', 'impro_finished', 'impro_expiring']) {
    await db.query("insert into notifications(user_id, kind, group_key, payload) values ($1, $2, $3, '{}')", [users.dan, k, `t:${k}`]);
  }
  await expectErr('violates check constraint', () => db.query("insert into notifications(user_id, kind, group_key, payload) values ($1, 'continuation', 'x', '{}')", [users.dan]));
  await expectErr('violates check constraint', () => db.query("insert into purge_log(kind, status) values ('zzz', 'ok')"));
});
await check('droits: purge, rappels, orphelins et planification réservés au serveur', async () => {
  for (const f of ['impro_purge_due()', 'impro_queue_orphans()', 'impro_enqueue_reminders()', "schedule_jobs('https://x.example/functions/v1', 'secret')", 'unschedule_jobs()', 'enable_expiry_purge(true)', 'impro_advance_due()']) {
    await expectErr('permission denied', () => as(users.alice, `select public.${f}`));
    await expectErr('permission denied', () => as(null, `select public.${f}`));
  }
  await db.exec('set role service_role');
  try { await db.query('select public.impro_purge_due()'); await db.query('select public.impro_enqueue_reminders()'); await db.query('select public.impro_queue_orphans()'); } finally { await db.exec('reset role'); }
});

// ───────────── Chantier D: mode asynchrone, matchmaking, notifications ─────────────
// `mm`: table de 4 (explicite); `mmd`: valeurs par défaut du serveur (3 dessinateurs).
const mm = (u, total = 4, max = 4, hours = 24) => rpc(u, 'impro_matchmake', [total, max, hours]);
const mmd = (u) => rpc(u, 'impro_matchmake', [null, null, null]);
// Ferme toutes les parties en recrutement restantes (chaque scénario repart d'une recherche vierge).
const closeOpen = async () => {
  await db.exec('alter table impro_games disable trigger impro_games_guard');
  await db.query("update impro_games set status = 'abandoned', ended_reason = 'cancelled', finished_at = now(), expires_at = now() + interval '48 hours', deadline_at = null where mode = 'async' and recruiting and status = 'drawing'");
  await db.exec('alter table impro_games enable trigger impro_games_guard');
};
const fresh = async () => { await closeOpen(); await clearFor(NAMES); };
const openGames = async () => raw("select id, total_cases, max_players, draw_seconds from impro_games where mode = 'async' and visibility = 'open' and recruiting and status = 'drawing'");
// Positionne l'échéance ou l'ancienneté d'une partie (le garde-fou normal l'interdit).
const tweak = async (g, sql, ...params) => {
  await db.exec('alter table impro_games disable trigger impro_games_guard');
  await db.query(`update impro_games set ${sql} where id = $1`, [g.id, ...params]);
  await db.exec('alter table impro_games enable trigger impro_games_guard');
};
const secondsLeft = async (g) => Number((await raw('select extract(epoch from deadline_at - now()) s from impro_games where id = $1', [g.id]))[0].s);

await check('asynchrone immédiat: « Jouer » ouvre tout de suite l\'éditeur, sans salon d\'attente; la relance ne duplique rien', async () => {
  await fresh();
  const a = await mmd('alice');
  const v = a.game;
  if (a.outcome !== 'created' || v.status !== 'drawing' || v.step !== 'drawing' || v.position !== 1 || v.recruiting !== true) throw new Error(JSON.stringify([a.outcome, v.status, v.recruiting]));
  if (v.my_action !== 'draw' || v.deadline_at !== null || v.min_players !== 2 || v.max_players !== 3 || v.total_cases !== 4 || v.visibility !== 'open' || !v.theme || v.theme_secret || v.counts.players !== 1) throw new Error(JSON.stringify(v));
  const again = await mmd('alice');
  if (again.outcome !== 'searching' || again.game.id !== a.game.id || (await openGames()).length !== 1) throw new Error('relance: nouveau salon');
  await submit('alice', a.game, 1);
  const after = await view('alice', a.game.id);
  const s = await secondsLeft(a.game);
  if (after.status !== 'drawing' || !after.recruiting || after.my_action !== 'wait' || s < 86300 || s > 86400) throw new Error(`fenêtre: ${s}`);
  // Dessiner encore: une nouvelle partie, jamais la même.
  const next = await mmd('alice');
  if (next.outcome !== 'created' || next.game.id === a.game.id) throw new Error('« dessiner encore » devait créer une nouvelle partie');
  // Trois dessinateurs par défaut: les deux suivants rejoignent, le troisième dessin ferme la table et ouvre le vote.
  await fresh();
  const t = await mmd('alice');
  await submit('alice', t.game, 1);
  const b = await mmd('bob'); const c = await mmd('chloe');
  if (b.game.id !== t.game.id || c.game.id !== t.game.id || (await mmd('dan')).game.id === t.game.id) throw new Error('table de 3 non respectée');
  await submit('bob', t.game, 1); await submit('chloe', t.game, 1);
  const tv = await view('alice', t.game.id);
  if (tv.status !== 'voting' || tv.proposals.length !== 3) throw new Error(`3 dessins attendus: ${tv.status}`);
});
await check('recrutement: les suivants rejoignent, dessinent sans rien voir des autres, la table complète lance la révélation', async () => {
  await fresh();
  const a = await mm('alice');
  await submit('alice', a.game, 1);
  const deadline = (await view('alice', a.game.id)).deadline_at;
  const b = await mm('bob');
  if (b.outcome !== 'joined' || b.game.id !== a.game.id) throw new Error('bob n\'a pas rejoint la partie d\'alice');
  if (b.game.my_action !== 'draw' || b.game.proposals.length !== 0 || b.game.counts.submitted !== 1) throw new Error(`bob voit: ${JSON.stringify(b.game.proposals)}`);
  await submit('bob', a.game, 1);
  await mm('chloe'); await submit('chloe', a.game, 1);
  let v = await view('alice', a.game.id);
  if (v.status !== 'drawing' || !v.recruiting || v.deadline_at !== deadline) throw new Error(`3/4: ${v.status}, fenêtre modifiée par un nouveau venu`);
  await expectErr('PHASE_CLOSED', () => vote('alice', a.game, 1, 'bob'));
  const d = await mm('dan');
  if (d.game.id !== a.game.id || d.game.counts.players !== 4) throw new Error('dan n\'a pas rejoint');
  const e = await mm('eve');
  if (e.outcome !== 'created' || e.game.id === a.game.id) throw new Error('table complète: eve devait créer une autre partie');
  await submit('dan', a.game, 1);
  v = await view('alice', a.game.id);
  if (v.status !== 'voting' || v.recruiting || v.proposals.length !== 4) throw new Error(`table complète et tous ont dessiné: ${v.status}`);
  await expectErr('GAME_NOT_OPEN', async () => rpc('zoe', 'impro_join', [(await raw('select invite_token t from impro_games where id = $1', [a.game.id]))[0].t]));
  const names = ['alice', 'bob', 'chloe', 'dan'];
  for (let i = 0; i < 4; i++) await vote(names[i], a.game, 1, names[(i + 1) % 4]);
  v = await view('alice', a.game.id);
  if (v.status !== 'drawing' || v.position !== 2 || v.recruiting || v.cases.length !== 1) throw new Error(`case 2: ${v.status} ${v.position}`);
  await expectErr('GAME_NOT_OPEN', async () => rpc('eve', 'impro_join', [(await raw('select invite_token t from impro_games where id = $1', [a.game.id]))[0].t]));
});
await check('fin de fenêtre avec trois dessins: révélation et vote avec ceux qui ont dessiné; un inscrit sans dessin vote aussi', async () => {
  await fresh();
  const a = await mm('alice'); await mm('bob'); await mm('chloe'); await mm('dan');
  await submit('alice', a.game, 1); await submit('bob', a.game, 1); await submit('chloe', a.game, 1);
  await tweak(a.game, "deadline_at = now() - interval '10 seconds'");
  await cron();
  let v = await view('alice', a.game.id);
  if (v.status !== 'voting' || v.recruiting || v.proposals.length !== 3 || v.coin_pending) throw new Error(`${v.status} ${v.proposals.length}`);
  const d = await view('dan', a.game.id);
  if (d.my_action !== 'vote') throw new Error(`dan: ${d.my_action}`);
  await vote('alice', a.game, 1, 'bob'); await vote('bob', a.game, 1, 'alice'); await vote('chloe', a.game, 1, 'alice'); await vote('dan', a.game, 1, 'alice');
  v = await view('alice', a.game.id);
  if (v.status !== 'drawing' || v.position !== 2 || v.cases.length !== 1 || v.cases[0].method !== 'majority' || v.cases[0].proposal_id !== await pid(a.game, 1, 'alice')) throw new Error(`${v.status} ${JSON.stringify(v.cases)}`);
  const late = await mm('eve');
  if (late.outcome !== 'created' || late.game.id === a.game.id) throw new Error('retardataire placé dans une partie déjà révélée');
});
await check('fin de fenêtre avec deux dessins: pile ou face directement, sans vote, sans attendre un troisième', async () => {
  await fresh();
  const a = await mm('alice'); await mm('bob'); await mm('chloe');
  await submit('alice', a.game, 1); await submit('bob', a.game, 1);
  await tweak(a.game, "deadline_at = now() - interval '10 seconds'");
  await cron();
  const v = await view('alice', a.game.id);
  const c = v.cases[0];
  if (v.status !== 'drawing' || v.position !== 2 || v.recruiting || c?.method !== 'coin' || c.coin.reason !== 'two' || c.coin.finalists.join() !== 'A,B') throw new Error(`${v.status} ${JSON.stringify(v.cases)}`);
  if ((await view('chloe', a.game.id)).my_action !== 'draw' || (await raw('select count(*)::int n from impro_votes where game_id = $1', [a.game.id]))[0].n) throw new Error('un vote a été demandé');
  const late = await mm('dan');
  if (late.outcome !== 'created' || late.game.id === a.game.id) throw new Error('retardataire placé dans une partie déjà jouée');
});
await check('table de deux explicite: le deuxième dessin lance le pile ou face tout de suite, sans fenêtre à attendre', async () => {
  await fresh();
  const a = await mm('alice', 4, 2, 24);
  const b = await mm('bob', 4, 2, 24);
  if (b.outcome !== 'joined' || b.game.id !== a.game.id) throw new Error('bob n\'a pas rejoint');
  await submit('alice', a.game, 1);
  if ((await view('alice', a.game.id)).position !== 1) throw new Error('démarré trop tôt');
  await submit('bob', a.game, 1);
  const v = await view('bob', a.game.id);
  if (v.position !== 2 || v.recruiting || v.cases[0]?.method !== 'coin') throw new Error(`${v.position} ${JSON.stringify(v.cases)}`);
  if ((await mm('chloe', 4, 2, 24)).game.id === a.game.id) throw new Error('place proposée dans une table de 2 déjà jouée');
});
await check('un seul dessin à la fin de la fenêtre: jamais de vote, la partie reste ouverte jusqu\'à un deuxième dessinateur, puis une fenêtre plus courte', async () => {
  await fresh();
  const a = await mm('alice');
  await submit('alice', a.game, 1);
  await tweak(a.game, "deadline_at = now() - interval '10 seconds'");
  await cron(); await cron();
  let v = await view('alice', a.game.id);
  if (v.status !== 'drawing' || !v.recruiting || v.deadline_at !== null || v.cases.length) throw new Error(`${v.status} ${v.deadline_at}`);
  if ((await raw('select count(*)::int n from impro_results where game_id = $1', [a.game.id]))[0].n || (await raw('select count(*)::int n from impro_votes where game_id = $1', [a.game.id]))[0].n) throw new Error('résultat ou vote inventé');
  const b = await mm('bob');
  if (b.outcome !== 'joined' || b.game.id !== a.game.id || b.game.deadline_at !== null) throw new Error('bob devait rejoindre la partie en attente');
  await submit('bob', a.game, 1);
  const s = await secondsLeft(a.game);
  if (s < 43100 || s > 43200) throw new Error(`fenêtre de reprise: ${s}`);
  await tweak(a.game, "deadline_at = now() - interval '10 seconds'");
  await cron();
  v = await view('alice', a.game.id);
  if (v.status !== 'drawing' || v.position !== 2 || v.recruiting || v.cases[0]?.method !== 'coin' || v.cases[0].coin.reason !== 'two') throw new Error(`${v.status} ${JSON.stringify(v.cases)}`);
});
await check('équité: un nouveau venu a au moins la moitié de la durée; une partie trop avancée n\'est pas proposée; un dessin existant est préféré à un salon vide', async () => {
  await fresh();
  const a = await mm('alice');
  await submit('alice', a.game, 1);
  await tweak(a.game, "deadline_at = now() + interval '5 hours'");
  const b = await mm('bob');
  if (b.outcome !== 'created' || b.game.id === a.game.id) throw new Error('partie trop avancée proposée');
  await tweak(a.game, "deadline_at = now() + interval '13 hours'");
  const c = await mm('chloe');
  if (c.outcome !== 'joined' || c.game.id !== a.game.id) throw new Error('partie avec dessin non préférée au salon vide');
  const t = (await raw('select invite_token t from impro_games where id = $1', [a.game.id]))[0].t;
  await tweak(a.game, "deadline_at = now() + interval '11 hours'");
  await expectErr('GAME_NOT_OPEN', () => rpc('dan', 'impro_join', [t]));
  if ((await rpc('dan', 'impro_peek_invite', [t])).joinable !== false) throw new Error('aperçu: encore joignable');
  await tweak(a.game, "deadline_at = now() + interval '13 hours'");
  if ((await rpc('dan', 'impro_peek_invite', [t])).joinable !== true) throw new Error('aperçu: non joignable');
  if ((await rpc('dan', 'impro_join', [t])).outcome !== 'joined') throw new Error('lien d\'invitation d\'une partie en recrutement');
});
await check('salon vide: plus proposé après 24 h, abandonné après 48 h par la tâche planifiée; changer d\'options supprime son propre salon vide', async () => {
  await fresh();
  const a = await mm('alice');
  await tweak(a.game, "created_at = now() - interval '25 hours'");
  const b = await mm('bob');
  if (b.outcome !== 'created' || b.game.id === a.game.id) throw new Error('salon vide trop ancien proposé');
  await tweak(a.game, "created_at = now() - interval '49 hours'");
  await cron();
  const v = await view('alice', a.game.id);
  if (v.status !== 'abandoned' || v.ended_reason !== 'inactive' || v.cases.length) throw new Error(`${v.status} ${v.ended_reason}`);
  await closeOpen();
  const a2 = await mm('alice');
  if (a2.outcome !== 'created' || a2.game.id === a.game.id) throw new Error('nouvelle recherche impossible après abandon');
  const a3 = await mm('alice', 8, 4, 24);
  if (a3.outcome !== 'created' || (await raw('select 1 from impro_games where id = $1', [a2.game.id])).length) throw new Error('ancien salon vide non supprimé');
  await mm('bob', 8, 4, 24);
  const a4 = await mm('alice', 4, 4, 12);
  if ((await view('alice', a3.game.id)).status !== 'drawing' || a4.game.id === a3.game.id) throw new Error('un salon qui accueille déjà quelqu\'un ne doit pas être refermé');
});
await check('recrutement: seules les demandes identiques (cases, joueurs, délai) sont réunies; parties privées jamais proposées', async () => {
  await fresh();
  const priv = await create('fay', 'async', { max: 4, keep: true });
  const ids = new Set();
  for (const [u, cfg] of [['alice', [4, 4, 24]], ['bob', [8, 4, 24]], ['chloe', [4, 3, 24]], ['dan', [4, 4, 12]]]) ids.add((await mm(u, ...cfg)).game.id);
  if (ids.size !== 4 || ids.has(priv.id) || (await openGames()).length !== 4) throw new Error('configurations mélangées');
  const same = await mm('eve', 8, 4, 24);
  if (same.outcome !== 'joined' || same.game.total_cases !== 8) throw new Error('demande identique non réunie');
  for (const bad of [[1, 4, 24], [4, 1, 24], [4, 11, 24], [4, 4, 5], [65, 4, 24]]) await expectErr('INVALID_CONFIG', () => mm('zoe', ...bad));
});
await check('recrutement: annulation tant que la partie est vide, quitter rend la place; recruiting ne peut plus être activé', async () => {
  await fresh();
  const a = await mm('alice');
  const c = await rpc('alice', 'impro_cancel', [a.game.id]);
  if (c.game.status !== 'abandoned') throw new Error(c.game.status);
  const b = await mm('alice');
  await mm('bob');
  await expectErr('ILLEGAL_PHASE', () => rpc('alice', 'impro_cancel', [b.game.id]));
  await rpc('bob', 'impro_leave', [b.game.id]);
  const v = await view('alice', b.game.id);
  if (v.counts.players !== 1 || v.status !== 'drawing') throw new Error('place non rendue');
  const priv = await create('fay', 'async', { keep: true });
  await expectErr('IMMUTABLE_CONFIG', () => db.query('update impro_games set recruiting = true where id = $1', [priv.id]));
});
await check('parties privées: lobby, minimum 2 joueurs, lancement à l\'échéance, jamais en recrutement', async () => {
  await fresh();
  const g = await lobby('async', 'alice', ['bob', 'chloe']);
  const v = await view('alice', g.id);
  if (v.recruiting || v.status !== 'drawing') throw new Error(`${v.status} ${v.recruiting}`);
  const p = await create('fay', 'async', { max: 4, keep: true });
  await rpc('zoe', 'impro_join', [p.token]);
  const pv = await view('fay', p.id);
  if (pv.status !== 'lobby' || pv.recruiting || pv.min_players !== 2) throw new Error(`${pv.status}`);
  const m = await mm('dan');
  if (m.game.id === p.id) throw new Error('partie privée proposée');
});
await check('parties simultanées: plusieurs parties à la fois, chacune indépendante, jusqu\'à la limite (6)', async () => {
  await clearFor(NAMES);
  const games = [];
  for (let i = 0; i < 3; i++) games.push(await lobby('async', 'alice', ['bob', 'chloe'], { keep: true }));
  for (const g of games) await submit('alice', g, 1);
  const mine = (await as(users.alice, 'select * from impro_my_games()')).map((r) => r.impro_my_games).filter((r) => games.some((g) => g.id === r.id));
  if (mine.length !== 3 || mine.some((m) => m.my_action !== 'wait' || m.mode !== 'async')) throw new Error(JSON.stringify(mine.map((m) => m.my_action)));
  for (const g of games) { const v = await view('bob', g.id); if (v.my_action !== 'draw' || v.counts.submitted !== 1) throw new Error('parties mélangées'); }
  for (let i = 0; i < 3; i++) games.push(await create('alice', 'async', { max: 3, keep: true }));
  await expectErr('ASYNC_LIMIT', () => create('alice', 'async', { max: 3, keep: true }));
  await expectErr('ASYNC_LIMIT', () => mm('alice'));
  const other = await create('zoe', 'async', { max: 3, keep: true });
  await expectErr('ASYNC_LIMIT', () => join('alice', other));
  await rpc('alice', 'impro_cancel', [games[5].id]);
  await join('alice', other);
  const rejoin = await rpc('alice', 'impro_join', [other.token]);
  if (rejoin.outcome !== 'joined') throw new Error('un joueur déjà inscrit ne doit jamais être bloqué par la limite');
});

const pushers = { alice: 'a', bob: 'b', chloe: 'c' };
await check('notifications async: début, votes ouverts, nouvelle case, fin — un seul message par événement, jamais à celui qui agit', async () => {
  await clearFor(NAMES);
  for (const [u, k] of Object.entries(pushers)) await db.query("insert into push_subscriptions(user_id, endpoint, p256dh, auth) values ($1, $2, 'k', 'a') on conflict (endpoint) do nothing", [users[u], `https://push.example/${u}`]);
  await db.query('delete from notifications');
  const g = await lobby('async', 'alice', ['bob', 'chloe'], { total: 2 });
  const kinds = async () => (await raw("select u.n, k.kind, k.count from notifications k join (select id, case id when $1 then 'alice' when $2 then 'bob' else 'chloe' end n from profiles) u on u.id = k.user_id where k.group_key like $3 order by u.n, k.kind", [users.alice, users.bob, `impro:${g.id}:%`])).map((r) => `${r.n}:${r.kind}`).join();
  if (await kinds() !== 'alice:impro_started,bob:impro_started') throw new Error(`début: ${await kinds()}`);
  await db.query('delete from notifications');
  for (const n of ['alice', 'bob', 'chloe']) await submit(n, g, 1);
  if (await kinds() !== 'alice:impro_vote,bob:impro_vote') throw new Error(`votes: ${await kinds()}`);
  await db.query('delete from notifications');
  for (const [i, n] of ['alice', 'bob', 'chloe'].entries()) await vote(n, g, 1, ['alice', 'bob', 'chloe'][(i + 1) % 3]);
  if (await kinds() !== 'alice:impro_draw,bob:impro_draw') throw new Error(`nouvelle case: ${await kinds()}`);
  await db.query('delete from notifications');
  await playRound(g, ['alice', 'bob', 'chloe'], 2);
  if (await kinds() !== 'alice:impro_finished,alice:impro_vote,bob:impro_finished,bob:impro_vote') throw new Error(`fin: ${await kinds()}`);
  if ((await raw("select count(*)::int n from notifications where kind = 'impro_survivor'"))[0].n) throw new Error('message redondant « case survivante »');
  const url = (await raw("select payload ->> 'url' u from notifications where group_key like $1 limit 1", [`impro:${g.id}:%`]))[0].u;
  if (url !== `/#/game/${g.id}`) throw new Error(url);
});
await check('notifications: jamais pour une partie live, ni pour un joueur sans abonnement', async () => {
  await db.query('delete from notifications');
  const l = await lobby('live', 'alice', ['bob', 'chloe'], { total: 2 });
  await rpc('alice', 'impro_host_step', [l.id, 'lobby']);
  for (const n of ['alice', 'bob', 'chloe']) await submit(n, l, 1);
  await rpc('alice', 'impro_host_step', [l.id, 'drawing']);
  if ((await raw('select count(*)::int n from notifications'))[0].n) throw new Error('notification pour une partie live');
  const g = await lobby('async', 'dan', ['eve', 'fay']);
  if ((await raw("select count(*)::int n from notifications where user_id in ($1, $2, $3)", [users.dan, users.eve, users.fay]))[0].n) throw new Error('notification sans abonnement');
});
await check('notifications (recrutement): rien avant le verdict; avec deux dessins aucun « à toi de voter », seulement la nouvelle case; à trois, vote signalé sauf à celui qui publie en dernier', async () => {
  await fresh();
  await db.query('delete from notifications');
  const kinds = async (g) => (await raw("select case k.user_id when $1 then 'alice' when $2 then 'bob' else 'chloe' end n, k.kind from notifications k where k.group_key like $3 order by 1, 2", [users.alice, users.bob, `impro:${g.id}:%`])).map((r) => `${r.n}:${r.kind}`).join();
  const a = await mm('alice'); await mm('bob'); await mm('chloe');
  for (const n of ['alice', 'bob']) await submit(n, a.game, 1);
  if (await kinds(a.game) !== '') throw new Error(`notification prématurée: ${await kinds(a.game)}`);
  await tweak(a.game, "deadline_at = now() - interval '10 seconds'");
  await cron();
  if (await kinds(a.game) !== 'alice:impro_draw,bob:impro_draw,chloe:impro_draw') throw new Error(`fin de fenêtre à deux dessins: ${await kinds(a.game)}`);
  await closeOpen(); await clearFor(NAMES);
  await db.query('delete from notifications');
  const b = await mm('alice', 4, 3, 24); await mm('bob', 4, 3, 24); await mm('chloe', 4, 3, 24);
  for (const n of ['alice', 'bob', 'chloe']) await submit(n, b.game, 1);
  if (await kinds(b.game) !== 'alice:impro_vote,bob:impro_vote') throw new Error(`table complète: ${await kinds(b.game)}`);
});
await check('asynchrone complet: retour des joueurs après plusieurs échéances, absent écarté, fin automatique sans animateur', async () => {
  await clearFor(NAMES);
  const g = await lobby('async', 'alice', ['bob', 'chloe', 'dan'], { total: 2 });
  const team = ['alice', 'bob', 'chloe'];
  // dan ne revient jamais; les trois autres jouent à leur rythme, les échéances faisant avancer la partie.
  for (let pos = 1; pos <= 2; pos++) {
    for (const n of team) await submit(n, g, pos);
    await backdate(g, { deadline: true });
    await cron();
    for (let i = 0; i < 3; i++) await vote(team[i], g, pos, team[(i + 1) % 3]).catch((e) => { if (!/PHASE_CLOSED|STALE/.test(e.message)) throw e; });
    await backdate(g, { deadline: true });
    await cron();
  }
  const v = await view('alice', g.id);
  if (v.status !== 'finished' || v.cases.length !== 2 || v.players.find((p) => p.seat === 4).status !== 'left') throw new Error(`${v.status} ${v.cases.length}`);
});

// ───────────── Pile ou face: deux propositions, égalités, absence de vote, Live ─────────────
const ALL = [...NAMES, 'zoe'];
const bitsVal = (r) => r.reduce((n, b) => n * 2 + b, 0);
/** Cohérence d'un verdict par pile ou face: essais rejetés (hors plage) puis essai accepté, dont la valeur désigne le gagnant parmi les finalistes. */
const checkCoin = (c) => {
  if (c.method !== 'coin' || !c.coin) throw new Error(`pas de pile ou face: ${JSON.stringify(c)}`);
  const k = c.coin.finalists.length;
  const m = Math.ceil(Math.log2(k));
  const rounds = c.coin.rounds;
  if (k < 2 || !rounds.length || rounds.some((r) => r.length !== m || r.some((b) => b !== 0 && b !== 1))) throw new Error(`lancers incohérents: ${JSON.stringify(c.coin)}`);
  if (rounds.slice(0, -1).some((r) => bitsVal(r) < k)) throw new Error('un essai en plage a été rejeté');
  const last = bitsVal(rounds[rounds.length - 1]);
  if (last >= k || c.coin.finalists[last] !== c.label) throw new Error(`gagnant ≠ dernier essai: ${JSON.stringify(c.coin)} ${c.label}`);
};
/** Partie async de `n` joueurs: tous dessinent la case 1; `votes[i]` = auteur (index) pour lequel vote le joueur i (null: pas de vote). */
const votedGame = async (n, votes, total = 4) => {
  const names = ALL.slice(0, n);
  const g = await lobby('async', names[0], names.slice(1), { total });
  for (const u of names) await submit(u, g, 1);
  if ((await view(names[0], g.id)).status !== 'voting') throw new Error('vote non ouvert');
  for (let i = 0; i < n; i++) if (votes[i] !== null) await vote(names[i], g, 1, names[votes[i]]);
  return { g, names, v: await view(names[0], g.id) };
};

await check('deux propositions (async): aucun vote, pile ou face immédiat (A = Pile, B = Face), un seul résultat', async () => {
  await clearFor(NAMES);
  const g = await lobby('async', 'alice', ['bob'], { total: 4 });
  await submit('alice', g, 1);
  if ((await view('alice', g.id)).position !== 1) throw new Error('lancé trop tôt');
  await submit('bob', g, 1);
  const v = await view('alice', g.id);
  if (v.status !== 'drawing' || v.position !== 2 || v.cases.length !== 1) throw new Error(`${v.status} ${v.position}`);
  const c = v.cases[0];
  const ck = 'position proposal_id label image_path author votes method coin'.split(' ');
  if (Object.keys(c).sort().join() !== ck.sort().join()) throw new Error(`clés: ${Object.keys(c)}`);
  checkCoin(c);
  if (c.coin.reason !== 'two' || c.coin.finalists.join() !== 'A,B' || c.coin.rounds.length !== 1 || c.coin.rounds[0].length !== 1) throw new Error(JSON.stringify(c.coin));
  // Pile (0) = proposition A, Face (1) = proposition B.
  if (c.label !== (c.coin.rounds[0][0] === 0 ? 'A' : 'B')) throw new Error('Pile/Face ≠ A/B');
  if ((await raw('select count(*)::int n from impro_votes where game_id = $1', [g.id]))[0].n || (await raw('select count(*)::int n from impro_results where game_id = $1', [g.id]))[0].n !== 1) throw new Error('vote ou doublon');
  if ((await view('bob', g.id)).my_action !== 'draw') throw new Error('bob devrait dessiner la case suivante, pas voter');
  // Le verdict est conservé: relectures, reconnexions et résolution rejouée ne changent rien.
  const before = JSON.stringify(v.cases[0]);
  for (let i = 0; i < 4; i++) {
    if (JSON.stringify((await view(i % 2 ? 'alice' : 'bob', g.id)).cases[0]) !== before) throw new Error('verdict variable');
    await rpc(i % 2 ? 'alice' : 'bob', 'impro_poll', [g.id, null, false]);
  }
  if ((await raw('select count(*)::int n from impro_results where game_id = $1', [g.id]))[0].n !== 1) throw new Error('verdict dupliqué');
});
await check('trois inscrits mais deux dessins: pile ou face à la fin du délai; personne n\'est pénalisé pour un vote qui n\'a pas eu lieu', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe'], { total: 4 });
  await submit('alice', g, 1); await submit('bob', g, 1);
  await backdate(g, { deadline: true });
  await cron();
  const v = await view('chloe', g.id);
  if (v.position !== 2 || v.status !== 'drawing' || v.cases[0].coin?.reason !== 'two') throw new Error(JSON.stringify(v.cases));
  checkCoin(v.cases[0]);
  const idle = Object.fromEntries((await raw('select user_id, idle_rounds from impro_players where game_id = $1', [g.id])).map((r) => [r.user_id, r.idle_rounds]));
  if (idle[users.alice] !== 0 || idle[users.bob] !== 0) throw new Error(`les dessinateurs sont inactifs: ${JSON.stringify(idle)}`);
  if (idle[users.chloe] !== 1) throw new Error('chloe, qui n\'a pas dessiné, doit être comptée');
});
await check('trois et quatre propositions: vote normal (aucun pile ou face tant qu\'une majorité existe)', async () => {
  for (const n of [3, 4]) {
    const { g, v } = await votedGame(n, Array(n).fill(null));
    if (v.status !== 'voting' || v.proposals.length !== n || v.coin_pending || v.cases.length) throw new Error(`${n}: ${v.status}`);
    const names = ALL.slice(0, n);
    for (let i = 0; i < n - 1; i++) await vote(names[i], g, 1, i === 1 ? names[0] : names[1]);
    const w = await view(names[0], g.id);
    if (w.status !== 'voting') throw new Error('le vote doit attendre tous les votants');
    await vote(names[n - 1], g, 1, names[1]);
    const r = await view(names[0], g.id);
    if (r.cases.length !== 1 || r.cases[0].method !== 'majority' || r.cases[0].coin !== null) throw new Error(`${n}: ${JSON.stringify(r.cases)}`);
  }
});
await check('égalité entre 3, 4, 5, 6 et 7 propositions: pile ou face entre toutes les ex æquo, lancers cohérents', async () => {
  for (const n of [3, 4, 5, 6, 7]) {
    const { v } = await votedGame(n, Array.from({ length: n }, (_, i) => (i + 1) % n));
    if (v.cases.length !== 1) throw new Error(`${n}: ${v.status}`);
    const c = v.cases[0];
    checkCoin(c);
    if (c.coin.reason !== 'tie' || c.coin.finalists.length !== n || c.votes !== 1) throw new Error(`${n}: ${JSON.stringify(c)}`);
  }
});
await check('égalité en tête entre deux propositions sur cinq: les autres ne participent pas au départage', async () => {
  const seen = new Set();
  for (let i = 0; i < 24; i++) {
    // a→b, b→a, c→a, d→b, e→c: a et b ont 2 voix, c en a 1.
    const { g, v } = await votedGame(5, [1, 0, 0, 1, 2]);
    const c = v.cases[0];
    checkCoin(c);
    const leaders = [await pid(g, 1, 'alice'), await pid(g, 1, 'bob')];
    if (c.coin.finalists.length !== 2 || c.coin.reason !== 'tie' || c.votes !== 2 || !leaders.includes(c.proposal_id)) throw new Error(JSON.stringify(c));
    seen.add(c.proposal_id === leaders[0] ? 'a' : 'b');
  }
  if (seen.size !== 2) throw new Error('un des deux ex æquo n\'a jamais gagné en 24 parties');
});
await check('pile ou face à k candidats: exactement 1/k chacun (k de 2 à 8, nombres impairs compris), essais hors plage rejetés', async () => {
  const N = 12000;
  for (let k = 2; k <= 8; k++) {
    const ids = Array.from({ length: k }, () => crypto.randomUUID());
    const rows = await raw(`select w, count(*)::int n from (select public.impro_coin_pick($1::uuid[]) ->> 'winner' as w from generate_series(1, ${N})) t group by w`, [ids]);
    const got = Object.fromEntries(rows.map((r) => [r.w, r.n]));
    const sigma = Math.sqrt(N * (1 / k) * (1 - 1 / k));
    for (const id of ids) if (Math.abs((got[id] ?? 0) - N / k) > 5 * sigma) throw new Error(`k=${k}: ${got[id] ?? 0} victoires sur ${N} (attendu ${(N / k).toFixed(0)})`);
  }
  // Lancers imposés: l'essai hors plage est rejeté puis recommencé, le gagnant suit le dernier essai.
  const ids = Array.from({ length: 5 }, () => crypto.randomUUID());
  const pick = async (script) => (await raw('select public.impro_coin_pick($1::uuid[], $2::int[]) r', [ids, script]))[0].r;
  const r1 = await pick([1, 1, 1, 1, 0, 1, 0, 1, 1]);
  if (JSON.stringify(r1.rounds) !== '[[1,1,1],[1,0,1],[0,1,1]]' || r1.winner !== ids[3]) throw new Error(JSON.stringify(r1));
  const r2 = await pick([0, 0, 0]);
  if (r2.rounds.length !== 1 || r2.winner !== ids[0]) throw new Error(JSON.stringify(r2));
  const r3 = (await raw('select public.impro_coin_pick($1::uuid[], $2::int[]) r', [ids.slice(0, 3), [1, 1, 0, 1]]))[0].r;
  if (JSON.stringify(r3.rounds) !== '[[1,1],[0,1]]' || r3.winner !== ids[1]) throw new Error(JSON.stringify(r3));
  const r4 = (await raw('select public.impro_coin_pick($1::uuid[], $2::int[]) r', [ids.slice(0, 2), [1]]))[0].r;
  if (r4.winner !== ids[1] || JSON.stringify(r4.rounds) !== '[[1]]') throw new Error(JSON.stringify(r4));
  await expectErr('ILLEGAL_PHASE', () => raw('select public.impro_coin_pick($1::uuid[])', [[ids[0]]]));
});
await check('aucun client ne choisit, ne relance ni ne manipule un verdict: fonctions internes fermées, résultats immuables', async () => {
  const g = await lobby('async', 'alice', ['bob'], { total: 4 });
  await submit('alice', g, 1); await submit('bob', g, 1);
  for (const f of ['impro_coin_pick($1::uuid[])', 'impro_coin_bit()', 'impro_toss($1)', 'impro_resolve($1)']) {
    await expectErr('permission denied', () => as(users.alice, `select public.${f}`, f.includes('$1') ? [f.includes('uuid[]') ? [crypto.randomUUID(), crypto.randomUUID()] : g.id] : []));
  }
  await expectErr('permission denied', () => as(users.alice, 'update impro_results set proposal_id = proposal_id'));
  await expectErr('IMMUTABLE', () => db.query('update impro_results set proposal_id = proposal_id').catch((e) => { throw new Error(/forbid|immuable|modif/i.test(e.message) ? 'IMMUTABLE' : e.message); }));
  await expectErr('PHASE_CLOSED', () => vote('bob', g, 1, 'alice'));
});
await check('jamais de vote quand la pièce décide: ni à deux dessins, ni après un pile ou face (async)', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe'], { total: 4 });
  await submit('alice', g, 1); await submit('bob', g, 1);
  await backdate(g, { deadline: true });
  await cron();
  for (const [u, a] of [['alice', 'bob'], ['bob', 'alice'], ['chloe', 'alice']]) await expectErr('PHASE_CLOSED', () => vote(u, g, 1, a));
  const mine = (await as(users.chloe, 'select * from impro_my_games()')).map((r) => r.impro_my_games).find((r) => r.id === g.id);
  if (mine.my_action !== 'draw' || mine.step !== 'drawing') throw new Error(JSON.stringify(mine));
});
await check('notifications: avec un pile ou face, ni « à toi de voter » ni « case survivante » en double; seulement la nouvelle case', async () => {
  await clearFor(NAMES);
  for (const [u] of Object.entries(pushers)) await db.query("insert into push_subscriptions(user_id, endpoint, p256dh, auth) values ($1, $2, 'k', 'a') on conflict (endpoint) do nothing", [users[u], `https://push.example/${u}`]);
  await db.query('delete from notifications');
  const g = await lobby('async', 'alice', ['bob', 'chloe'], { total: 3 });
  await db.query('delete from notifications');
  await submit('alice', g, 1); await submit('bob', g, 1);
  await backdate(g, { deadline: true });
  await cron();
  const rows = (await raw("select u.n, k.kind from notifications k join (select id, case id when $1 then 'alice' when $2 then 'bob' else 'chloe' end n from profiles) u on u.id = k.user_id where k.group_key like $3 order by 1, 2", [users.alice, users.bob, `impro:${g.id}:%`])).map((r) => `${r.n}:${r.kind}`).join();
  if (rows !== 'alice:impro_draw,bob:impro_draw,chloe:impro_draw') throw new Error(rows);
});
await check('absence: un joueur qui ne dessine pas est écarté après deux tours de pile ou face; les dessinateurs, sans vote à faire, ne sont jamais inactifs', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe'], { total: 4 });
  for (let pos = 1; pos <= 2; pos++) {
    await submit('alice', g, pos); await submit('bob', g, pos);
    await backdate(g, { deadline: true });
    await cron();
  }
  const v = await view('alice', g.id);
  if (v.position !== 3 || v.status !== 'drawing' || v.players.find((p) => p.nickname && p.seat === 3).status !== 'left') throw new Error(`${v.status} ${v.position}`);
  const rows = await raw('select user_id, idle_rounds, status from impro_players where game_id = $1', [g.id]);
  if (rows.filter((r) => r.status === 'active').some((r) => r.idle_rounds !== 0)) throw new Error('dessinateur compté inactif');
  if ((await raw('select count(*)::int n from impro_results where game_id = $1 and coin is not null', [g.id]))[0].n !== 2) throw new Error('2 pile ou face attendus');
});

const toss = (g) => rpc('alice', 'impro_host_step', [g.id, 'reveal']);
await check('live, deux propositions: la régie lance la pièce au lieu d\'ouvrir un vote; un seul résultat, identique pour la régie, les joueurs et l\'écran', async () => {
  const g = await lobby('live', 'alice', ['bob', 'chloe'], { total: 3 });
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  await submit('bob', g, 1); await submit('chloe', g, 1);
  await rpc('alice', 'impro_host_step', [g.id, 'drawing']);
  let v = await view('bob', g.id);
  if (v.step !== 'reveal' || v.proposals.length !== 2 || v.counts.proposals !== 2 || v.coin_pending || v.cases.length) throw new Error(`${v.step}`);
  await expectErr('PHASE_CLOSED', () => vote('bob', g, 1, 'chloe'));
  await expectErr('permission denied', () => as(users.alice, 'select impro_open_voting($1)', [g.id]));
  // Le minuteur ne lance jamais la pièce.
  await backdate(g, { deadline: true }); await cron();
  if ((await view('alice', g.id)).step !== 'reveal') throw new Error('le temps a déclenché le lancer');
  const d = await rpc('zoe', 'impro_display_join', [g.display]);
  if (d.step !== 'reveal') throw new Error('écran désynchronisé');
  await toss(g);
  v = await view('alice', g.id);
  if (v.step !== 'result' || v.status !== 'result' || v.cases.length !== 1 || v.coin_pending || !v.phase_at || Date.now() - Date.parse(v.phase_at) > 60000) throw new Error(JSON.stringify([v.step, v.cases.length]));
  checkCoin(v.cases[0]);
  if (v.cases[0].coin.reason !== 'two') throw new Error('raison attendue: two');
  await expectErr('STALE_STEP', () => toss(g));
  await expectErr('GAME_NOT_FOUND', () => rpc('bob', 'impro_host_step', [g.id, 'reveal']));
  await db.query('select public.impro_resolve($1)', [g.id]);
  const views = [await view('alice', g.id), await view('bob', g.id), await view('chloe', g.id), await rpc('zoe', 'impro_get_display', [g.id])];
  const sig = JSON.stringify(views[0].cases[0]);
  if (views.some((x) => JSON.stringify(x.cases[0]) !== sig || x.step !== 'result')) throw new Error('verdicts différents selon l\'écran');
  if ((await raw('select count(*)::int n from impro_results where game_id = $1', [g.id]))[0].n !== 1) throw new Error('plusieurs résultats');
  await rpc('alice', 'impro_host_step', [g.id, 'result']);
  v = await view('bob', g.id);
  if (v.position !== 2 || v.status !== 'drawing') throw new Error(v.status);
});
await check('live, trois propositions: la régie ouvre le vote; égalité après vote: pile ou face dévoilé par la régie, un seul bouton', async () => {
  const g = await lobby('live', 'alice', ['bob', 'chloe', 'dan'], { total: 2 });
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  for (const u of ['alice', 'bob', 'chloe', 'dan']) await submit(u, g, 1);
  await rpc('alice', 'impro_host_step', [g.id, 'drawing']);
  await toss(g);
  if ((await view('bob', g.id)).step !== 'voting') throw new Error('trois propositions ou plus: vote');
  const order = ['alice', 'bob', 'chloe', 'dan'];
  for (let i = 0; i < 4; i++) await vote(order[i], g, 1, order[(i + 1) % 4]);
  await rpc('alice', 'impro_host_step', [g.id, 'voting']);
  let v = await view('bob', g.id);
  if (v.step !== 'result_hidden' || !v.coin_pending || v.cases.length || v.proposals.some((p) => p.selected !== null || p.votes !== null)) throw new Error(`${v.step} ${v.coin_pending}`);
  const d = await rpc('zoe', 'impro_display_join', [g.display]);
  if (d.coin_pending !== true || d.cases.length) throw new Error('écran: verdict divulgué');
  await rpc('alice', 'impro_host_step', [g.id, 'result_hidden']);
  v = await view('chloe', g.id);
  if (v.step !== 'result' || v.coin_pending) throw new Error(v.step);
  checkCoin(v.cases[0]);
  if (v.cases[0].coin.reason !== 'tie' || v.cases[0].coin.finalists.join() !== 'A,B,C,D' || Date.now() - Date.parse(v.phase_at) > 60000) throw new Error(JSON.stringify(v.cases[0].coin));
  const dd = await rpc('zoe', 'impro_get_display', [g.id]);
  if (JSON.stringify(dd.cases[0]) !== JSON.stringify(v.cases[0])) throw new Error('écran ≠ joueur');
});
await check('live à deux dessinateurs (l\'animateur dessine): chaque case se joue à pile ou face, jamais de vote, de la première à la dernière case', async () => {
  const g = await lobby('live', 'alice', ['bob'], { total: 3 });
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  for (let pos = 1; pos <= 3; pos++) {
    await submit('alice', g, pos); await submit('bob', g, pos);
    await rpc('alice', 'impro_host_step', [g.id, 'drawing']);
    let v = await view('bob', g.id);
    if (v.step !== 'reveal' || v.counts.proposals !== 2) throw new Error(`case ${pos}: ${v.step}`);
    await expectErr('ILLEGAL_PHASE', () => db.query('select public.impro_open_voting($1)', [g.id]));
    await toss(g);
    v = await view('bob', g.id);
    if (v.step !== 'result' || v.cases.length !== pos || v.cases[pos - 1].coin?.reason !== 'two') throw new Error(`case ${pos}: ${v.step}`);
    if ((await raw('select count(*)::int n from impro_votes where game_id = $1', [g.id]))[0].n !== 0) throw new Error('un vote existe');
    await rpc('alice', 'impro_host_step', [g.id, 'result']);
  }
  const end = await view('alice', g.id);
  if (end.status !== 'finished' || end.cases.length !== 3) throw new Error(end.status);
});
await check('live à quatre places avec seulement deux propositions: pile ou face sans vote; avec quatre propositions: vote normal', async () => {
  const g = await lobby('live', 'alice', ['bob', 'chloe', 'dan'], { total: 2 });
  if ((await view('alice', g.id)).max_players !== 4) throw new Error('quatre places attendues');
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  await submit('bob', g, 1); await submit('dan', g, 1);
  await rpc('alice', 'impro_host_step', [g.id, 'drawing']);
  let v = await view('chloe', g.id);
  if (v.step !== 'reveal' || v.counts.proposals !== 2 || v.counts.players !== 4) throw new Error(`${v.step}`);
  await toss(g);
  v = await view('chloe', g.id);
  if (v.step !== 'result' || v.cases[0].coin?.reason !== 'two' || v.cases[0].votes !== null) throw new Error(JSON.stringify(v.cases[0]));
  await rpc('alice', 'impro_host_step', [g.id, 'result']);
  for (const u of ['alice', 'bob', 'chloe', 'dan']) await submit(u, g, 2);
  await rpc('alice', 'impro_host_step', [g.id, 'drawing']);
  await toss(g);
  v = await view('chloe', g.id);
  if (v.step !== 'voting' || v.counts.proposals !== 4) throw new Error(`quatre propositions: ${v.step}`);
});
// ───────────── Présentation des règles (Live, état auxiliaire du lobby) ─────────────
const rules = (u, g, card) => rpc(u, 'impro_host_rules', [g.id, card]);
await check('présentation des règles: pilotée par la seule régie, identique pour régie, joueurs, écran et retardataire; la partie ne démarre pas tant qu\'elle est ouverte', async () => {
  const g = await create('alice', 'live', { total: 8, max: 6 });
  await join('bob', g); await join('chloe', g);
  if ((await view('bob', g.id)).rules_card !== null) throw new Error('présentation ouverte par défaut');
  await expectErr('GAME_NOT_FOUND', () => rules('bob', g, 0));
  await expectErr('GAME_NOT_FOUND', () => rpc('zoe', 'impro_host_rules', [g.id, 0]));
  await expectErr('INVALID_CONFIG', () => rules('alice', g, 6));
  await expectErr('INVALID_CONFIG', () => rules('alice', g, -1));
  const r = await rules('alice', g, 0);
  if (r.outcome !== 'rules' || r.game.rules_card !== 0) throw new Error(JSON.stringify(r.outcome));
  await rules('alice', g, 3);
  const disp = await rpc('zoe', 'impro_display_join', [g.display]);
  const seen = [await view('alice', g.id), await view('bob', g.id), await view('chloe', g.id), disp, await rpc('zoe', 'impro_get_display', [g.id])];
  if (seen.some((v) => v.rules_card !== 3 || v.status !== 'lobby' || v.step !== 'lobby')) throw new Error(seen.map((v) => v.rules_card));
  // Arrivée tardive ou reconnexion: l'état réel de la présentation.
  await join('dan', g);
  if ((await view('dan', g.id)).rules_card !== 3) throw new Error('retardataire');
  // Idempotent: rejouer le même carton ne change rien.
  const rev = (await view('alice', g.id)).rev;
  await rules('alice', g, 3);
  if ((await view('alice', g.id)).rev !== rev) throw new Error('rev modifié sans changement');
  // Rien n'est lancé ni enregistré par la présentation.
  const row = (await raw('select status, position, deadline_at, result_shown from impro_games where id = $1', [g.id]))[0];
  if (row.status !== 'lobby' || row.position !== 0 || row.deadline_at !== null) throw new Error(JSON.stringify(row));
  for (const t of ['impro_proposals', 'impro_votes', 'impro_results']) if ((await raw(`select count(*)::int n from ${t} where game_id = $1`, [g.id]))[0].n !== 0) throw new Error(`${t} non vide`);
  // Aucun démarrage accidentel, par aucun chemin.
  await expectErr('RULES_OPEN', () => rpc('alice', 'impro_host_step', [g.id, 'lobby']));
  await expectErr('RULES_OPEN', () => rpc('alice', 'impro_start', [g.id]));
  if ((await view('alice', g.id)).status !== 'lobby') throw new Error('la partie a démarré');
  // Navigation arrière, interruption, relance depuis le début.
  await rules('alice', g, 2);
  if ((await view('bob', g.id)).rules_card !== 2) throw new Error('retour au carton précédent');
  await rules('alice', g, null);
  if ((await view('bob', g.id)).rules_card !== null || (await rpc('zoe', 'impro_get_display', [g.id])).rules_card !== null) throw new Error('interruption');
  await rules('alice', g, 0);
  if ((await view('chloe', g.id)).rules_card !== 0) throw new Error('relance');
  // Fin de présentation: tout revient au lobby, la partie démarre ensuite comme avant (un seul geste, sans aucune présentation).
  await rules('alice', g, null);
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  const v = await view('bob', g.id);
  if (v.status !== 'drawing' || v.position !== 1 || v.rules_card !== null || !v.deadline_at) throw new Error(JSON.stringify([v.status, v.rules_card]));
  await expectErr('ILLEGAL_PHASE', () => rules('alice', g, 0));
});
await check('présentation des règles: refusée hors Live; le thème secret n\'y figure jamais; une partie lancée sans présentation suit le parcours habituel', async () => {
  const a = await lobby('async', 'alice', ['bob']);
  await expectErr('NOT_LIVE', () => rules('alice', a, 0));
  const g = await create('alice', 'live', { theme: 'Surprise', secret: true });
  await join('bob', g); await join('chloe', g);
  await rules('alice', g, 4);
  const v = await view('bob', g.id);
  if (v.rules_card !== 4 || v.theme !== null || JSON.stringify(await rpc('zoe', 'impro_display_join', [g.display])).includes('Surprise')) throw new Error('thème secret divulgué');
  await rules('alice', g, null);
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  if ((await view('bob', g.id)).theme !== 'Surprise') throw new Error('thème non dévoilé au lancement');
  const h = await create('alice', 'live', { total: 4 });
  await join('bob', h); await join('chloe', h);
  await rpc('alice', 'impro_host_step', [h.id, 'lobby']);
  if ((await view('bob', h.id)).rules_card !== null) throw new Error('lancement sans présentation modifié');
});
await check('présentation des règles: annuler la partie reste possible pendant la présentation', async () => {
  const g = await create('alice', 'live', {});
  await join('bob', g);
  await rules('alice', g, 1);
  await rpc('alice', 'impro_cancel', [g.id]);
  const v = await view('alice', g.id);
  if (v.status !== 'abandoned' || v.rules_card !== null) throw new Error(`${v.status} ${v.rules_card}`);
});
await check('vue d\'une partie: les résultats des autres parties ne dupliquent ni ne révèlent rien (même position dans deux parties)', async () => {
  const a = await lobby('live', 'alice', ['bob'], { total: 4 });
  await rpc('alice', 'impro_host_step', [a.id, 'lobby']);
  await submit('alice', a, 1); await submit('bob', a, 1);
  await rpc('alice', 'impro_host_step', [a.id, 'drawing']);
  await toss(a);
  const b = await lobby('live', 'chloe', ['dan'], { total: 4 });
  await rpc('chloe', 'impro_host_step', [b.id, 'lobby']);
  await submit('chloe', b, 1); await submit('dan', b, 1);
  await rpc('chloe', 'impro_host_step', [b.id, 'drawing']);
  const v = await rpc('dan', 'impro_get_game', [b.id]);
  if (v.proposals.length !== 2 || v.proposals.some((p) => p.author !== null || p.selected !== null)) throw new Error(JSON.stringify(v.proposals.map((p) => [p.label, p.author, p.selected])));
});
// ───────────── Formats 32 et 64 cases (migration 0010) ─────────────
await check('formats longs: 32 et 64 cases acceptés en Live et en Multi asynchrone, 65 refusé; options et bornes de impro_rules', async () => {
  const r = await rpc('alice', 'impro_rules');
  if (r.total_cases.options.join() !== '4,8,16,32,64' || r.total_cases.default !== 4 || r.total_cases.max !== 64 || r.total_cases.min !== 2) throw new Error(JSON.stringify(r.total_cases));
  if (r.players.live_default !== 4 || r.live.draw_seconds !== 180 || r.live.vote_seconds !== 60 || r.players.async_default !== 3) throw new Error('paramètres par défaut modifiés');
  for (const n of [32, 64]) {
    const l = await create('alice', 'live', { total: n });
    const a = await create('bob', 'async', { total: n });
    if ((await view('alice', l.id)).total_cases !== n || (await view('bob', a.id)).total_cases !== n) throw new Error(`${n} cases non conservées`);
  }
  await expectErr('INVALID_CONFIG', () => create('alice', 'live', { total: 65 }));
  const g = await create('alice', 'live', { total: 8 });
  await rpc('alice', 'impro_update_config', [g.id, null, 64, null, null, null, null, null]);
  if ((await view('alice', g.id)).total_cases !== 64) throw new Error('modification de la régie vers 64 cases');
  await expectErr('INVALID_CONFIG', () => rpc('alice', 'impro_update_config', [g.id, null, 65, null, null, null, null, null]));
});
await check('parcours complet de 64 cases en Live à deux dessinateurs: 64 pile ou face sans vote, position 64 atteinte, BD terminée', async () => {
  const g = await lobby('live', 'alice', ['bob'], { total: 64 });
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  for (let pos = 1; pos <= 64; pos++) {
    await submit('alice', g, pos); await submit('bob', g, pos);
    await rpc('alice', 'impro_host_step', [g.id, 'drawing']);
    await toss(g);
    const v = await view('bob', g.id);
    if (v.step !== 'result' || v.cases.length !== pos || v.position !== pos) throw new Error(`case ${pos}: ${v.step} ${v.cases.length}`);
    await rpc('alice', 'impro_host_step', [g.id, 'result']);
  }
  const end = await view('alice', g.id);
  if (end.status !== 'finished' || end.cases.length !== 64 || end.ended_reason !== 'completed') throw new Error(`${end.status} ${end.cases.length}`);
  if (end.cases.map((c) => c.position).join() !== Array.from({ length: 64 }, (_, i) => i + 1).join()) throw new Error('ordre des cases');
  if ((await raw('select count(*)::int n from impro_results where game_id = $1', [g.id]))[0].n !== 64) throw new Error('résultats');
  const size = JSON.stringify(end).length;
  console.log(`  taille de la vue finale (2 dessinateurs, 64 cases): ${(size / 1024).toFixed(0)} Ko`);
  if (size > 110 * 1024) throw new Error(`vue trop lourde: ${(size / 1024).toFixed(0)} Ko`);
  if (end.proposals.filter((p) => p.selected).length !== 64) throw new Error('cases retenues absentes de la vue');
});
await check('parcours complet de 64 cases en Live à quatre dessinateurs avec vote: majorité et départage, BD terminée', async () => {
  const g = await lobby('live', 'alice', ['bob', 'chloe', 'dan'], { total: 64 });
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  const order = ['alice', 'bob', 'chloe', 'dan'];
  for (let pos = 1; pos <= 64; pos++) {
    for (const u of order) await submit(u, g, pos);
    await rpc('alice', 'impro_host_step', [g.id, 'drawing']);
    await rpc('alice', 'impro_host_step', [g.id, 'reveal']);
    // Cycle de votes: égalité parfaite (pièce) une case sur deux, majorité nette sinon.
    for (let i = 0; i < 4; i++) await vote(order[i], g, pos, pos % 2 ? order[(i + 1) % 4] : order[(i + 1) % 4 === i ? 1 : (i === 0 ? 1 : 0)]);
    await rpc('alice', 'impro_host_step', [g.id, 'voting']);
    let v = await view('bob', g.id);
    if (v.step === 'result_hidden') await rpc('alice', 'impro_host_step', [g.id, 'result_hidden']);
    v = await view('bob', g.id);
    if (v.step !== 'result' || v.cases.length !== pos) throw new Error(`case ${pos}: ${v.step}`);
    await rpc('alice', 'impro_host_step', [g.id, 'result']);
  }
  const end = await view('alice', g.id);
  if (end.status !== 'finished' || end.cases.length !== 64) throw new Error(`${end.status} ${end.cases.length}`);
  const kb = JSON.stringify(end).length / 1024;
  console.log(`  taille de la vue finale (4 dessinateurs, 64 cases): ${kb.toFixed(0)} Ko`);
  if (kb > 110) throw new Error(`vue trop lourde: ${kb.toFixed(0)} Ko`);
  // Formats courts: toutes les propositions révélées restent dans la vue (inchangé).
  const short = await lobby('live', 'alice', ['bob'], { total: 4 });
  await rpc('alice', 'impro_host_step', [short.id, 'lobby']);
  for (let pos = 1; pos <= 2; pos++) { await submit('alice', short, pos); await submit('bob', short, pos); await rpc('alice', 'impro_host_step', [short.id, 'drawing']); await toss(short); await rpc('alice', 'impro_host_step', [short.id, 'result']); }
  const sv = await view('alice', short.id);
  if (sv.proposals.length !== 4) throw new Error(`format court: ${sv.proposals.length} propositions (4 attendues), étape ${sv.step}, cases ${sv.total_cases}, position ${sv.position}`);
});
await check('Multi asynchrone à 64 cases: création, dessins et fin de première case avec les formats longs', async () => {
  const g = await lobby('async', 'alice', ['bob', 'chloe'], { total: 64 });
  await submit('alice', g, 1); await submit('bob', g, 1); await submit('chloe', g, 1);
  for (const [u, a] of [['alice', 'bob'], ['bob', 'chloe'], ['chloe', 'alice']]) await vote(u, g, 1, a);
  const v = await view('alice', g.id);
  if (v.position !== 2 || v.total_cases !== 64 || v.cases.length !== 1) throw new Error(`${v.position} ${v.total_cases}`);
});
await check('live: aucun Joker ni choix du résultat pour la régie; le verdict ne se relance pas', async () => {
  const g = await lobby('live', 'alice', ['bob', 'chloe'], { total: 2 });
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  await submit('bob', g, 1); await submit('chloe', g, 1);
  await rpc('alice', 'impro_host_step', [g.id, 'drawing']);
  await toss(g);
  const first = JSON.stringify((await view('alice', g.id)).cases[0]);
  for (const step of ['reveal', 'voting', 'drawing', 'result_hidden']) await expectErr('STALE_STEP', () => rpc('alice', 'impro_host_step', [g.id, step]));
  if (JSON.stringify((await view('alice', g.id)).cases[0]) !== first) throw new Error('verdict modifié');
  const sig = (await raw("select pg_get_function_arguments(p.oid) a from pg_proc p where p.proname = 'impro_host_step'"))[0].a;
  if (/winner|result|proposal|side/i.test(sig)) throw new Error(`la régie ne doit pas pouvoir désigner un résultat: ${sig}`);
});

// ───────────── Chantier E: audit de sécurité ─────────────
const PUBLIC_API = ['impro_rules', 'impro_create_game', 'impro_update_config', 'impro_peek_invite', 'impro_join', 'impro_leave', 'impro_start', 'impro_cancel',
  'impro_host_step', 'impro_host_timer', 'impro_host_rules', 'impro_submit_proposal', 'impro_vote', 'impro_get_game', 'impro_poll', 'impro_display_join', 'impro_get_display',
  'impro_my_games', 'impro_matchmake', 'impro_can_upload', 'impro_can_read_file'];
await check('audit des droits: seule l\'API publique est exécutable par un client; rien par anon; chemin de recherche figé', async () => {
  const fns = await raw("select p.proname, p.prosecdef, p.proconfig, has_function_privilege('authenticated', p.oid, 'execute') auth, has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('service_role', p.oid, 'execute') srv from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'impro\\_%' and p.proname not like 'impro\\_%\\_trg'");
  const exposed = new Set(fns.filter((f) => f.auth).map((f) => f.proname));
  const extra = [...exposed].filter((n) => !PUBLIC_API.includes(n));
  const missing = PUBLIC_API.filter((n) => !exposed.has(n));
  if (extra.length || missing.length) throw new Error(`exposées en trop: ${extra}; manquantes: ${missing}`);
  const anon = fns.filter((f) => f.anon).map((f) => f.proname);
  if (anon.length) throw new Error(`exécutables par anon: ${anon}`);
  const loose = fns.filter((f) => f.prosecdef && !(f.proconfig ?? []).some((c) => /^search_path=/.test(c))).map((f) => f.proname);
  if (loose.length) throw new Error(`SECURITY DEFINER sans search_path figé: ${loose}`);
  // Les fonctions de déclencheurs ne sont jamais appelables directement.
  for (const t of ['impro_touch()', 'impro_games_guard()', 'impro_votes_guard()']) await expectErr('permission denied', () => as(users.alice, `select public.${t}`)).catch(async (e) => { if (!/trigger/i.test(e.message)) throw e; });
  const tables = await raw("select c.relname, c.relrowsecurity rls, (select count(*)::int from pg_policy p where p.polrelid = c.oid) pol from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname like 'impro\\_%' and c.relkind = 'r'");
  const bad = tables.filter((t) => !t.rls || t.pol !== 0).map((t) => t.relname);
  if (tables.length < 6 || bad.length) throw new Error(`tables sans RLS fermée: ${bad}`);
  const names = [['impro_rules'], ['impro_my_games'], ['impro_get_game', crypto.randomUUID()]];
  for (const [fn, ...args] of names) await expectErr('permission denied', () => as(null, `select public.${fn}(${args.map((_, k) => `$${k + 1}`)})`, args));
});
await check('le jeton de l\'écran de diffusion n\'apparaît dans aucune réponse destinée aux joueurs, écrans ou tiers', async () => {
  const g = await lobby('live', 'alice', ['bob', 'chloe'], { total: 2 });
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  const d = await rpc('zoe', 'impro_display_join', [g.display]);
  const answers = [JSON.stringify(await rpc('bob', 'impro_get_game', [g.id])), JSON.stringify(await rpc('bob', 'impro_poll', [g.id, null, false])), JSON.stringify(await rpc('bob', 'impro_peek_invite', [g.token])),
    JSON.stringify(await as(users.bob, 'select * from impro_my_games()')), JSON.stringify(d), JSON.stringify(await rpc('zoe', 'impro_get_display', [g.id])), JSON.stringify(await rpc('zoe', 'impro_poll', [g.id, null, true])),
    JSON.stringify(await rpc('chloe', 'impro_join', [g.token]))];
  answers.forEach((a, k) => { if (a.includes(g.display)) throw new Error(`jeton d'affichage dans la réponse ${k}`); });
  if (!JSON.stringify(await rpc('alice', 'impro_get_game', [g.id])).includes(g.display)) throw new Error('l\'animateur doit recevoir le jeton');
});
await check('commandes d\'animateur: refusées à un joueur comme à un tiers, sans rien révéler', async () => {
  const g = await lobby('live', 'alice', ['bob', 'chloe'], { total: 2 });
  const cmds = [['impro_update_config', [g.id, 'x']], ['impro_start', [g.id]], ['impro_cancel', [g.id]], ['impro_host_step', [g.id, 'lobby']], ['impro_host_timer', [g.id, 'pause']], ['impro_host_rules', [g.id, 0]]];
  for (const u of ['bob', 'zoe']) for (const [fn, args] of cmds) await expectErr('GAME_NOT_FOUND', () => rpc(u, fn, args));
  if ((await view('alice', g.id)).status !== 'lobby') throw new Error('la partie a été modifiée');
});
await check('dépôt de fichiers: borné par joueur et par partie, chemins stricts, jamais dans le dossier d\'un autre', async () => {
  const g = await lobby('live', 'alice', ['bob', 'chloe'], { total: 2 });
  await rpc('alice', 'impro_host_step', [g.id, 'lobby']);
  const id = () => crypto.randomUUID();
  for (let k = 0; k < 6; k++) await upload('bob', g, id());
  await expectErr('row-level security', () => upload('bob', g, id()));
  const bad = [`${users.chloe}/${g.id}/${id().toUpperCase()}.png`, `${users.chloe}/${g.id}/../${id()}.png`, `${users.chloe}/${g.id}/${id()}.png.exe`, `${users.chloe}/${g.id}/${id()}.PNG`, `${users.chloe}/${'-'.repeat(36)}/${id()}.png`, `${users.bob}/${g.id}/${id()}.png`];
  for (const name of bad) await expectErr('row-level security', () => as(users.chloe, "insert into storage.objects(bucket_id, name, owner, metadata) values ('impro', $1, $2, '{\"size\":1000,\"mimetype\":\"image/png\"}')", [name, users.chloe]));
  await upload('chloe', g, id());
});
await check('un fichier d\'une autre partie, ou d\'un autre joueur, ne peut pas servir de proposition', async () => {
  const g1 = await lobby('live', 'alice', ['bob', 'chloe'], { total: 2 });
  const g2 = await lobby('live', 'dan', ['eve', 'fay'], { total: 2 });
  for (const g of [g1, g2]) await rpc(g === g1 ? 'alice' : 'dan', 'impro_host_step', [g.id, 'lobby']);
  const sub = crypto.randomUUID();
  const other = await upload('bob', g2.id ? g1 : g1, sub);
  await expectErr('INVALID_IMAGE', () => rpc('bob', 'impro_submit_proposal', [g1.id, 1, crypto.randomUUID(), other]));
  const mine = await upload('chloe', g1, crypto.randomUUID());
  await expectErr('INVALID_IMAGE', () => rpc('bob', 'impro_submit_proposal', [g1.id, 1, crypto.randomUUID(), mine]));
  // Un vote ne peut viser qu'une proposition révélée de la même partie et de la même case.
  for (const n of ['alice', 'bob', 'chloe']) if (n !== 'bob' || true) await submit(n, g1, 1).catch(() => undefined);
  for (const n of ['dan', 'eve', 'fay']) await submit(n, g2, 1);
  await rpc('alice', 'impro_host_step', [g1.id, 'drawing']); await rpc('alice', 'impro_host_step', [g1.id, 'reveal']);
  await rpc('dan', 'impro_host_step', [g2.id, 'drawing']); await rpc('dan', 'impro_host_step', [g2.id, 'reveal']);
  await expectErr('INVALID_PROPOSAL', async () => rpc('bob', 'impro_vote', [g1.id, 1, await pid(g2, 1, 'dan')]));
});
await check('matchmaking: durée absurde refusée proprement (pas de dépassement d\'entier)', async () => {
  for (const h of [0, -1, 49, 2147483647]) await expectErr('INVALID_CONFIG', () => mm('fay', 4, 4, h));
});
await check('aperçu d\'invitation limité en fréquence (anti-abus); les jetons de 256 bits rendent l\'énumération impraticable', async () => {
  const g = await create('zoe', 'live');
  await db.exec('delete from rate_limits');
  await expectErr('RATE_LIMITED', async () => { for (let k = 0; k < 40; k++) await rpc('dan', 'impro_peek_invite', [g.token], true); });
  const [{ len }] = await raw('select length(invite_token) len from impro_games where id = $1', [g.id]);
  if (len !== 64) throw new Error(`jeton de ${len} caractères`);
  // Limite connue: un appel qui échoue annule sa transaction, donc n'est pas compté (la sécurité repose sur l'entropie du jeton).
});

for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL`);
await close();
process.exit(fails ? 1 : 0);

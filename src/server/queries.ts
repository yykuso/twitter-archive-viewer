import type { DatabaseSync, SQLInputValue, SQLOutputValue, StatementSync } from 'node:sqlite';
import type {
  AccountSummary,
  DailyCount,
  DmConversation,
  DmMessage,
  ImportRecord,
  ImportStats,
  Like,
  Media,
  MediaType,
  Meta,
  MonthCount,
  MonthlyStats,
  Page,
  StatsSummary,
  Tweet,
  TweetDetail,
} from '../shared/types.ts';
import type { DbHolder } from './db-holder.ts';
import { aggregateDaily, aggregateMonthly, dayBuckets, monthBuckets, yearsWithTweets, type StatRow } from './stats.ts';
import { localMonth, nextMonth, zonedMidnightToUtc } from './timezone.ts';
import { encodeCursor, type KeysetCursor, type TweetFilter } from './params.ts';

type Row = Record<string, SQLOutputValue>;

// ---------- row accessors (pure) ----------

const str = (r: Row, k: string): string => {
  const v = r[k];
  if (typeof v !== 'string') throw new Error(`column ${k}: expected string, got ${typeof v}`);
  return v;
};
const strOrNull = (r: Row, k: string): string | null => {
  const v = r[k];
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') throw new Error(`column ${k}: expected string|null, got ${typeof v}`);
  return v;
};
const num = (r: Row, k: string): number => {
  const v = r[k];
  if (typeof v !== 'number') throw new Error(`column ${k}: expected number, got ${typeof v}`);
  return v;
};
const numOrNull = (r: Row, k: string): number | null => {
  const v = r[k];
  if (v === null || v === undefined) return null;
  if (typeof v !== 'number') throw new Error(`column ${k}: expected number|null, got ${typeof v}`);
  return v;
};

const toIso = (ms: number): string => new Date(ms).toISOString();
const toIsoOrNull = (ms: number | null): string | null => (ms === null ? null : toIso(ms));

/** メディア相対パス → `/media/<accountId>/...` の URL (各セグメントを URL エンコード) */
export const mediaUrl = (accountId: string, relPath: string): string =>
  `/media/${accountId}/${relPath.split('/').map(encodeURIComponent).join('/')}`;

/** meta の日時値は ISO 文字列でも epoch ms でも受け付けて ISO に正規化する */
export const normalizeInstant = (v: string | undefined): string | null => {
  if (v === undefined || v === '') return null;
  if (/^\d{10,16}$/.test(v)) return toIso(Number(v));
  const t = Date.parse(v);
  return Number.isNaN(t) ? v : new Date(t).toISOString();
};

const isMediaType = (v: string): v is MediaType =>
  v === 'photo' || v === 'video' || v === 'animated_gif';

export const toMedia = (r: Row, accountId: string): Media => {
  const type = str(r, 'type');
  if (!isMediaType(type)) throw new Error(`unknown media type: ${type}`);
  const file = strOrNull(r, 'file');
  return {
    type,
    url: file === null ? null : mediaUrl(accountId, file),
    width: numOrNull(r, 'width'),
    height: numOrNull(r, 'height'),
  };
};

const STATUS_URL_RE = /https?:\/\/(?:www\.|mobile\.)?(?:twitter|x)\.com\/(?:i\/web|[A-Za-z0-9_]+)\/status(?:es)?\/(\d{1,25})/g;

/** 本文中のツイート URL が指す ID (後ろにあるものから順。引用 URL は末尾に付くため) */
export const statusIdsIn = (text: string): string[] =>
  [...text.matchAll(STATUS_URL_RE)].map((m) => m[1] ?? '').reverse();

export const toTweet = (r: Row, media: readonly Media[], quoted: Tweet | null = null): Tweet => {
  const replyId = strOrNull(r, 'in_reply_to_status_id');
  return {
    id: str(r, 'id'),
    createdAt: toIso(num(r, 'created_at')),
    text: str(r, 'text'),
    lang: strOrNull(r, 'lang'),
    source: strOrNull(r, 'source'),
    replyTo: replyId === null ? null : { id: replyId, screenName: strOrNull(r, 'in_reply_to_screen_name') },
    isRetweet: num(r, 'is_retweet') !== 0,
    favoriteCount: num(r, 'favorite_count'),
    retweetCount: num(r, 'retweet_count'),
    deletedAt: toIsoOrNull(numOrNull(r, 'deleted_at')),
    removedAt: toIsoOrNull(numOrNull(r, 'removed_at')),
    edited: strOrNull(r, 'edit_group') !== null,
    superseded: num(r, 'is_superseded') !== 0,
    communityId: strOrNull(r, 'community_id'),
    media,
    quoted,
  };
};

const parseJson = (raw: string, what: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(`invalid JSON in ${what}: ${e instanceof Error ? e.message : String(e)}`);
  }
};

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

const parseStringArray = (raw: string, what: string): string[] => {
  const v = parseJson(raw, what);
  if (!isStringArray(v)) throw new Error(`${what}: expected string[]`);
  return v;
};

const parseReactions = (raw: string, what: string): DmMessage['reactions'] => {
  const v = parseJson(raw, what);
  if (!Array.isArray(v)) throw new Error(`${what}: expected array`);
  return v.map((x: unknown) => {
    if (typeof x !== 'object' || x === null) throw new Error(`${what}: bad reaction`);
    const o = x as Record<string, unknown>;
    if (typeof o['senderId'] !== 'string' || typeof o['reactionKey'] !== 'string') {
      throw new Error(`${what}: bad reaction`);
    }
    return { senderId: o['senderId'], reactionKey: o['reactionKey'] };
  });
};

export const toDmMessage = (r: Row, myId: string, accountId: string): DmMessage => ({
  id: str(r, 'id'),
  senderId: str(r, 'sender_id'),
  isMine: str(r, 'sender_id') === myId,
  createdAt: toIso(num(r, 'created_at')),
  text: str(r, 'text'),
  media: parseStringArray(str(r, 'media'), `dm_messages.media(${str(r, 'id')})`).map((p) => mediaUrl(accountId, p)),
  reactions: parseReactions(str(r, 'reactions'), `dm_messages.reactions(${str(r, 'id')})`),
  removedAt: toIsoOrNull(numOrNull(r, 'removed_at')),
});

export const toDmConversation = (r: Row): DmConversation => ({
  id: str(r, 'id'),
  isGroup: num(r, 'is_group') !== 0,
  participants: parseStringArray(str(r, 'participants'), `dm_conversations.participants(${str(r, 'id')})`),
  lastAt: toIso(num(r, 'last_at')),
  messageCount: num(r, 'message_count'),
});

/** limit+1 件取得した行から Page を作る */
export const toPage = <R, T>(
  rows: readonly R[],
  limit: number,
  map: (r: R) => T,
  cursorOf: (last: R) => string,
): Page<T> => {
  const pageRows = rows.slice(0, limit);
  const last = pageRows[pageRows.length - 1];
  const hasMore = rows.length > limit && last !== undefined;
  return { items: pageRows.map(map), nextCursor: hasMore ? cursorOf(last) : null };
};

// ---------- SQL builders (pure) ----------

export type BuiltQuery = { readonly sql: string; readonly params: readonly SQLInputValue[] };

const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const ftsPhrase = (s: string): string => `"${s.replaceAll('"', '""')}"`;
/** トライグラムは 3 文字以上必要 (コードポイント数で判定) */
const isFtsTerm = (s: string): boolean => [...s].length >= 3;

/**
 * 消失したアーカイブ日 = last_seen_at より後で最小の generated_at。
 * last_seen_at が最新なら該当なしで NULL (= 消失していない)。
 */
const removedAtExpr = (alias: string): string =>
  `(SELECT MIN(generated_at) FROM imports WHERE generated_at > ${alias}.last_seen_at) AS removed_at`;

const TWEET_COLS =
  't.id, t.created_at, t.text, t.lang, t.source, t.in_reply_to_status_id, t.in_reply_to_screen_name, ' +
  't.is_retweet, t.favorite_count, t.retweet_count, t.deleted_at, t.edit_group, t.is_superseded, t.community_id, ' +
  removedAtExpr('t');

const typeCondition = (type: TweetFilter['type']): string | null => {
  switch (type) {
    case 'original':
      return 't.is_reply = 0 AND t.is_retweet = 0';
    case 'reply':
      return 't.is_reply = 1';
    case 'retweet':
      return 't.is_retweet = 1';
    case 'all':
      return null;
  }
};

/** 「消失」= last_seen_at が取り込み済みの最大 generated_at より古い (取り込み無しなら該当なし) */
const removedCondition = (removed: TweetFilter['removed']): string | null => {
  switch (removed) {
    case 'include':
      return null;
    case 'exclude':
      return 't.last_seen_at >= ? AND t.deleted_at IS NULL';
    case 'only':
      return '(t.last_seen_at < ? OR t.deleted_at IS NOT NULL)';
  }
};

export const buildTweetQuery = (f: TweetFilter, maxGenerated: number | null): BuiltQuery => {
  const conds: string[] = ['t.is_superseded = 0'];
  const params: SQLInputValue[] = [];

  const ftsTerms = f.terms.filter(isFtsTerm);
  const likeTerms = f.terms.filter((t) => !isFtsTerm(t));
  const join = ftsTerms.length > 0 ? ' JOIN tweets_fts ON tweets_fts.rowid = t.rowid' : '';
  if (ftsTerms.length > 0) {
    conds.push('tweets_fts MATCH ?');
    params.push(ftsTerms.map(ftsPhrase).join(' AND '));
  }
  for (const term of likeTerms) {
    conds.push("t.text LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(term)}%`);
  }
  if (f.fromMs !== null) {
    conds.push('t.created_at >= ?');
    params.push(f.fromMs);
  }
  if (f.toMs !== null) {
    conds.push('t.created_at < ?');
    params.push(f.toMs);
  }
  const typeCond = typeCondition(f.type);
  if (typeCond !== null) conds.push(typeCond);
  if (f.mediaOnly) conds.push('t.has_media = 1');
  const removedCond = removedCondition(f.removed);
  if (removedCond !== null) {
    conds.push(removedCond);
    params.push(maxGenerated ?? 0);
  }
  if (f.cursor !== null) {
    const op = f.order === 'desc' ? '<' : '>';
    conds.push(`(t.created_at ${op} ? OR (t.created_at = ? AND t.id ${op} ?))`);
    params.push(f.cursor.createdAt, f.cursor.createdAt, f.cursor.id);
  }
  const dir = f.order === 'desc' ? 'DESC' : 'ASC';
  const where = ` WHERE ${conds.join(' AND ')}`;
  const sql = `SELECT ${TWEET_COLS} FROM tweets t${join}${where} ORDER BY t.created_at ${dir}, t.id ${dir} LIMIT ?`;
  params.push(f.limit + 1);
  return { sql, params };
};

export const buildLikesQuery = (
  terms: readonly string[],
  cursor: number | null,
  limit: number,
): BuiltQuery => {
  const conds: string[] = [];
  const params: SQLInputValue[] = [];
  for (const term of terms) {
    conds.push("full_text LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(term)}%`);
  }
  if (cursor !== null) {
    conds.push('ord > ?');
    params.push(cursor);
  }
  const where = conds.length > 0 ? ` WHERE ${conds.join(' AND ')}` : '';
  params.push(limit + 1);
  return {
    sql: `SELECT tweet_id, full_text, expanded_url, ord, ${removedAtExpr('likes')} FROM likes${where} ORDER BY ord ASC LIMIT ?`,
    params,
  };
};

/** リツイート本文といいね本文の比較用。URL の表記 (t.co / 展開済み) と空白の差を消す */
const normalizeForMatch = (s: string): string => s.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, '');

const MATCH_KEY_LENGTH = 15;

type RetweetBody = { readonly author: string; readonly body: string; readonly truncated: boolean };
export type RetweetIndex = ReadonlyMap<string, readonly RetweetBody[]>;

/** 「RT @名: 本文」を本文の先頭で引ける形にする。短い本文は偶然の一致が多いので入れない */
export const buildRetweetIndex = (texts: Iterable<string>): RetweetIndex => {
  const index = new Map<string, RetweetBody[]>();
  for (const text of texts) {
    const m = /^RT @(\w+):\s*([\s\S]*)$/.exec(text);
    if (m === null) continue;
    const norm = normalizeForMatch(m[2] ?? '');
    const truncated = norm.endsWith('…');
    const body = truncated ? norm.slice(0, -1) : norm;
    if (body.length < MATCH_KEY_LENGTH) continue;
    const key = body.slice(0, MATCH_KEY_LENGTH);
    const list = index.get(key) ?? [];
    list.push({ author: m[1] ?? '', body, truncated });
    index.set(key, list);
  }
  return index;
};

/** 本文が同じリツイートの投稿者。複数人に当てはまるときは決められないので null */
export const authorFromRetweets = (index: RetweetIndex, text: string): string | null => {
  const norm = normalizeForMatch(text);
  const hits = (index.get(norm.slice(0, MATCH_KEY_LENGTH)) ?? []).filter((r) => (r.truncated ? norm.startsWith(r.body) : norm === r.body));
  const authors = new Set(hits.map((r) => r.author));
  return authors.size === 1 ? (hits[0]?.author ?? null) : null;
};

// ---------- queries (db edge) ----------

export type Queries = ReturnType<typeof createQueries>;

/** import_stats JSON の検証 (壊れていれば例外) */
export const parseImportStats = (raw: string, what: string): ImportStats => {
  const rec = (v: unknown, name: string): Record<string, unknown> => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error(`${what}: ${name} must be an object`);
    return v as Record<string, unknown>;
  };
  const n = (o: Record<string, unknown>, k: string): number => {
    const v = o[k];
    if (typeof v !== 'number') throw new Error(`${what}: ${k} must be a number`);
    return v;
  };
  const table = (v: unknown, name: string) => {
    const o = rec(v, name);
    return { added: n(o, 'added'), updated: n(o, 'updated'), seen: n(o, 'seen') };
  };
  const root = rec(parseJson(raw, what), 'stats');
  const removed = rec(root['removed'], 'removed');
  return {
    tweets: table(root['tweets'], 'tweets'),
    likes: table(root['likes'], 'likes'),
    dmMessages: table(root['dmMessages'], 'dmMessages'),
    removed: { tweets: n(removed, 'tweets'), likes: n(removed, 'likes'), dmMessages: n(removed, 'dmMessages') },
    mediaFiles: n(root, 'mediaFiles'),
  };
};

export const toImportRecord = (r: Row, accountId: string, username: string): ImportRecord => ({
  id: num(r, 'id'),
  accountId,
  username,
  fileName: str(r, 'file_name'),
  fileSize: num(r, 'file_size'),
  generatedAt: toIso(num(r, 'generated_at')),
  startedAt: toIso(num(r, 'started_at')),
  finishedAt: toIso(num(r, 'finished_at')),
  stats: parseImportStats(str(r, 'stats'), `imports.stats(${num(r, 'id')})`),
});

const IMPORT_COLS = 'id, file_name, file_size, generated_at, started_at, finished_at, stats';

/**
 * 現在のハンドル (holder.get()) に対するクエリ群。
 * 準備済み文のキャッシュと maxGeneratedAt はハンドル単位 (WeakMap) なので、reopen 後は自動的に作り直される。
 */
export const createQueries = (holder: DbHolder, accountId: string, getTimeZone: () => string) => {
  const caches = new WeakMap<DatabaseSync, Map<string, StatementSync>>();
  const maxGenerated = new WeakMap<DatabaseSync, number | null>();
  const stmt = (sql: string): StatementSync => {
    const db = holder.get();
    let cache = caches.get(db);
    if (cache === undefined) {
      cache = new Map();
      caches.set(db, cache);
    }
    const hit = cache.get(sql);
    if (hit !== undefined) return hit;
    const s = db.prepare(sql);
    cache.set(sql, s);
    return s;
  };
  const all = (q: BuiltQuery | { sql: string; params: readonly SQLInputValue[] }): Row[] =>
    stmt(q.sql).all(...q.params);
  const get = (sql: string, ...params: SQLInputValue[]): Row | undefined => stmt(sql).get(...params);

  /** 取り込み済みアーカイブの最大 generated_at (無ければ null)。ハンドルごとにキャッシュ */
  const maxGeneratedAt = (): number | null => {
    const db = holder.get();
    if (maxGenerated.has(db)) return maxGenerated.get(db) ?? null;
    const r = get('SELECT MAX(generated_at) AS m FROM imports');
    const m = r === undefined ? null : numOrNull(r, 'm');
    maxGenerated.set(db, m);
    return m;
  };

  /** リツイート本文の索引。全件を読むのでハンドルごとにキャッシュ */
  const retweetIndexes = new WeakMap<DatabaseSync, RetweetIndex>();
  const retweetIndex = (): RetweetIndex => {
    const db = holder.get();
    const hit = retweetIndexes.get(db);
    if (hit !== undefined) return hit;
    const index = buildRetweetIndex(all({ sql: 'SELECT text FROM tweets WHERE is_retweet = 1', params: [] }).map((r) => str(r, 'text')));
    retweetIndexes.set(db, index);
    return index;
  };

  /** いいねしたツイートの投稿者を手元のデータから求める (自分のツイート → 自分の返信の宛先 → リツイートの本文) */
  const likeAuthors = (rows: readonly Row[]): ReadonlyMap<string, string> => {
    const authors = new Map<string, string>();
    if (rows.length === 0) return authors;
    const ids = rows.map((r) => str(r, 'tweet_id'));
    const marks = ids.map(() => '?').join(',');
    for (const r of rows) {
      const author = authorFromRetweets(retweetIndex(), str(r, 'full_text'));
      if (author !== null) authors.set(str(r, 'tweet_id'), author);
    }
    for (const r of all({
      sql: `SELECT in_reply_to_status_id AS id, in_reply_to_screen_name AS author FROM tweets
            WHERE in_reply_to_status_id IN (${marks}) AND in_reply_to_screen_name IS NOT NULL`,
      params: ids,
    })) authors.set(str(r, 'id'), str(r, 'author'));
    const username = metaValue('username');
    if (username !== '') {
      for (const r of all({ sql: `SELECT id FROM tweets WHERE is_retweet = 0 AND id IN (${marks})`, params: ids })) authors.set(str(r, 'id'), username);
    }
    return authors;
  };

  const loadMedia = (tweetIds: readonly string[]): Map<string, Media[]> => {
    const byTweet = new Map<string, Media[]>();
    if (tweetIds.length === 0) return byTweet;
    const placeholders = tweetIds.map(() => '?').join(',');
    const rows = all({
      sql: `SELECT tweet_id, idx, type, file, width, height FROM media WHERE tweet_id IN (${placeholders}) ORDER BY tweet_id, idx`,
      params: tweetIds,
    });
    for (const r of rows) {
      const id = str(r, 'tweet_id');
      const list = byTweet.get(id) ?? [];
      list.push(toMedia(r, accountId));
      byTweet.set(id, list);
    }
    return byTweet;
  };

  const hydrate = (rows: readonly Row[]): Tweet[] => {
    const quotedIds = [...new Set(rows.flatMap((r) => statusIdsIn(str(r, 'text'))))];
    const quotedRows =
      quotedIds.length === 0
        ? []
        : all({ sql: `SELECT ${TWEET_COLS} FROM tweets t WHERE t.id IN (${quotedIds.map(() => '?').join(',')})`, params: quotedIds });
    const media = loadMedia([...new Set([...rows, ...quotedRows].map((r) => str(r, 'id')))]);
    const mediaOf = (r: Row): readonly Media[] => media.get(str(r, 'id')) ?? [];
    const quotedById = new Map(quotedRows.map((r) => [str(r, 'id'), toTweet(r, mediaOf(r))]));
    return rows.map((r) => {
      const id = str(r, 'id');
      const quotedId = statusIdsIn(str(r, 'text')).find((q) => q !== id && quotedById.has(q));
      return toTweet(r, mediaOf(r), quotedId === undefined ? null : (quotedById.get(quotedId) ?? null));
    });
  };

  /** その ID のツイート。編集されていれば最新版 */
  const latestVersionRow = (id: string): Row | undefined =>
    get(
      `SELECT ${TWEET_COLS} FROM tweets t
       WHERE t.id = ? OR t.edit_group = (SELECT edit_group FROM tweets WHERE id = ?)
       ORDER BY t.is_superseded ASC LIMIT 1`,
      id,
      id,
    );

  const metaMap = (): Map<string, string> =>
    new Map(all({ sql: 'SELECT key, value FROM meta', params: [] }).map((r) => [str(r, 'key'), str(r, 'value')]));

  const count = (table: 'tweets' | 'likes' | 'dm_conversations'): number => {
    const r = get(`SELECT COUNT(*) AS n FROM ${table}${table === 'tweets' ? ' WHERE is_superseded = 0' : ''}`);
    return r === undefined ? 0 : num(r, 'n');
  };

  const metaValue = (key: string): string => {
    const r = get('SELECT value FROM meta WHERE key = ?', key);
    return r === undefined ? '' : str(r, 'value');
  };
  const myAccountId = (): string => metaValue('account_id');

  /** 統計用: 準備済み文キャッシュを汚さないよう専用の文を作り、配列で行を返させる */
  function* statRows(sql: string, params: readonly SQLInputValue[]): Generator<readonly SQLOutputValue[]> {
    const st = holder.get().prepare(sql);
    st.setReturnArrays(true);
    yield* st.iterate(...params) as Iterable<readonly SQLOutputValue[]>;
  }
  const numAt = (row: readonly SQLOutputValue[], i: number): number => {
    const v = row[i];
    if (typeof v !== 'number') throw new Error(`stats: column ${i}: expected number, got ${typeof v}`);
    return v;
  };

  const statsCache = new WeakMap<DatabaseSync, Map<string, StatsSummary>>();

  return {
    meta: (): Meta => {
      const m = metaMap();
      const storedId = m.get('account_id');
      const range = get('SELECT MIN(created_at) AS first, MAX(created_at) AS last FROM tweets');
      const avatar = m.get('avatar_file');
      const first = range === undefined ? null : numOrNull(range, 'first');
      const last = range === undefined ? null : numOrNull(range, 'last');
      const importCount = get('SELECT COUNT(*) AS n FROM imports');
      return {
        account:
          storedId === undefined
            ? null
            : { id: storedId, username: m.get('username') ?? '', displayName: m.get('display_name') ?? '' },
        profile: {
          bio: m.get('bio') ?? null,
          avatarUrl: avatar === undefined || avatar === '' ? null : mediaUrl(accountId, avatar),
        },
        archiveGeneratedAt: normalizeInstant(m.get('archive_generated_at')),
        importedAt: normalizeInstant(m.get('imported_at')),
        importCount: importCount === undefined ? 0 : num(importCount, 'n'),
        timezone: getTimeZone(),
        counts: { tweets: count('tweets'), likes: count('likes'), dmConversations: count('dm_conversations') },
        range: { first: toIsoOrNull(first), last: toIsoOrNull(last) },
      };
    },

    /** 取り込み履歴 (新しい順) */
    imports: (): ImportRecord[] =>
      all({ sql: `SELECT ${IMPORT_COLS} FROM imports ORDER BY id DESC`, params: [] }).map((r) => toImportRecord(r, accountId, metaValue('username'))),

    /** 同名・同サイズの ZIP の最新の取り込み記録 */
    latestImportOf: (fileName: string, fileSize: number): ImportRecord | null => {
      const r = get(
        `SELECT ${IMPORT_COLS} FROM imports WHERE file_name = ? AND file_size = ? ORDER BY id DESC LIMIT 1`,
        fileName,
        fileSize,
      );
      return r === undefined ? null : toImportRecord(r, accountId, metaValue('username'));
    },

    tweets: (f: TweetFilter): Page<Tweet> => {
      const rows = all(buildTweetQuery(f, maxGeneratedAt()));
      const page = toPage(rows, f.limit, (r) => r, (r) => encodeCursor(num(r, 'created_at'), str(r, 'id')));
      return { items: hydrate(page.items), nextCursor: page.nextCursor };
    },

    tweetDetail: (id: string): TweetDetail | null => {
      const row = get(`SELECT ${TWEET_COLS} FROM tweets t WHERE t.id = ?`, id);
      if (row === undefined) return null;
      const parentId = strOrNull(row, 'in_reply_to_status_id');
      const parentRow = parentId === null ? undefined : latestVersionRow(parentId);
      const group = strOrNull(row, 'edit_group');
      const otherRows =
        group === null
          ? []
          : all({
              sql: `SELECT ${TWEET_COLS} FROM tweets t WHERE t.edit_group = ? AND t.id <> ? ORDER BY CAST(t.id AS INTEGER) DESC`,
              params: [group, id],
            });
      // 返信は編集のどの版に付いていても同じツイートへの返信として出す
      const versionIds = [id, ...otherRows.map((r) => str(r, 'id'))];
      const replyRows = all({
        sql: `SELECT ${TWEET_COLS} FROM tweets t WHERE t.in_reply_to_status_id IN (${versionIds.map(() => '?').join(',')}) AND t.is_superseded = 0 ORDER BY t.created_at ASC, t.id ASC LIMIT 500`,
        params: versionIds,
      });
      const [tweet, ...replies] = hydrate([row, ...replyRows]);
      if (tweet === undefined) throw new Error(`tweet ${id}: hydrate returned no rows`);
      return { tweet, parent: parentRow === undefined ? null : (hydrate([parentRow])[0] ?? null), replies, otherVersions: hydrate(otherRows) };
    },

    /** 設定タイムゾーンでの月別件数。月の境界 (UTC ms) を求め、インデックス上の範囲 COUNT で数える (DST 対応) */
    calendar: (): MonthCount[] => {
      const timeZone = getTimeZone();
      const range = get('SELECT MIN(created_at) AS first, MAX(created_at) AS last FROM tweets');
      const first = range === undefined ? null : numOrNull(range, 'first');
      const last = range === undefined ? null : numOrNull(range, 'last');
      if (first === null || last === null) return [];
      const lastMonth = localMonth(last, timeZone);
      const boundary = (month: string): number => {
        const ms = zonedMidnightToUtc(`${month}-01`, timeZone);
        if (ms === null) throw new Error(`calendar: invalid month ${month}`);
        return ms;
      };
      const result: MonthCount[] = [];
      for (let month = localMonth(first, timeZone); month <= lastMonth; month = nextMonth(month)) {
        const r = get('SELECT COUNT(*) AS n FROM tweets INDEXED BY tweets_stats2 WHERE created_at >= ? AND created_at < ? AND is_superseded = 0', boundary(month), boundary(nextMonth(month)));
        const n = r === undefined ? 0 : num(r, 'n');
        if (n > 0) result.push({ month, count: n });
      }
      return result;
    },

    /** アカウント一覧用の要約。account_id が無い (空の) DB なら null */
    accountSummary: (): AccountSummary | null => {
      const m = metaMap();
      const id = m.get('account_id');
      if (id === undefined || id === '') return null;
      const last = get('SELECT MAX(finished_at) AS m FROM imports');
      const avatar = m.get('avatar_file');
      return {
        id,
        username: m.get('username') ?? '',
        displayName: m.get('display_name') ?? '',
        avatarUrl: avatar === undefined || avatar === '' ? null : mediaUrl(accountId, avatar),
        tweetCount: count('tweets'),
        lastImportedAt: toIsoOrNull(last === undefined ? null : numOrNull(last, 'm')),
        archiveGeneratedAt: normalizeInstant(m.get('archive_generated_at')),
      };
    },

    /** 統計。(DB ハンドル, タイムゾーン) ごとにメモリへキャッシュ (差し替え・リセットで DB を開き直すと自然に無効化される) */
    stats: (): StatsSummary => {
      const timeZone = getTimeZone();
      const db = holder.get();
      const cached = statsCache.get(db)?.get(timeZone);
      if (cached !== undefined) return cached;
      const range = get('SELECT MIN(created_at) AS first, MAX(created_at) AS last FROM tweets');
      const first = range === undefined ? null : numOrNull(range, 'first');
      const last = range === undefined ? null : numOrNull(range, 'last');
      const { months, bounds } = first === null || last === null ? { months: [], bounds: [] } : monthBuckets(first, last, timeZone);
      function* rows(): Generator<StatRow> {
        for (const r of statRows(
          'SELECT created_at, is_reply, is_retweet, has_media, deleted_at IS NOT NULL FROM tweets INDEXED BY tweets_stats2 WHERE is_superseded = 0 ORDER BY created_at',
          [],
        )) {
          yield { createdAt: numAt(r, 0), isReply: numAt(r, 1) !== 0, isRetweet: numAt(r, 2) !== 0, hasMedia: numAt(r, 3) !== 0, deleted: numAt(r, 4) !== 0 };
        }
      }
      const agg = months.length === 0 ? null : aggregateMonthly(rows(), months, bounds);
      const monthly: MonthlyStats[] = agg === null ? [] : agg.monthly;
      const t = agg?.totals ?? { tweets: 0, original: 0, replies: 0, retweets: 0, withMedia: 0, deleted: 0 };
      const maxG = maxGeneratedAt();
      const removed = maxG === null ? undefined : get('SELECT COUNT(*) AS n FROM tweets WHERE last_seen_at < ? AND is_superseded = 0', maxG);
      const dmMessages = get('SELECT COUNT(*) AS n FROM dm_messages');
      const summary: StatsSummary = {
        totals: {
          ...t,
          removed: removed === undefined ? 0 : num(removed, 'n'),
          likes: count('likes'),
          dmConversations: count('dm_conversations'),
          dmMessages: dmMessages === undefined ? 0 : num(dmMessages, 'n'),
        },
        first: toIsoOrNull(first),
        last: toIsoOrNull(last),
        years: yearsWithTweets(monthly),
        monthly,
      };
      const perTz = statsCache.get(db) ?? new Map<string, StatsSummary>();
      perTz.set(timeZone, summary);
      statsCache.set(db, perTz);
      return summary;
    },

    /** 指定年の日別件数 (設定タイムゾーン, 0 件の日は除く, 昇順) */
    dailyCounts: (year: number): DailyCount[] => {
      const { days, bounds } = dayBuckets(year, getTimeZone());
      const from = bounds[0] ?? 0;
      const to = bounds[bounds.length - 1] ?? 0;
      if (bounds.length < 2) throw new Error('stats: empty day buckets');
      function* times(): Generator<number> {
        for (const r of statRows('SELECT created_at FROM tweets INDEXED BY tweets_stats2 WHERE created_at >= ? AND created_at < ? AND is_superseded = 0 ORDER BY created_at', [from, to])) {
          yield numAt(r, 0);
        }
      }
      return aggregateDaily(times(), days, bounds);
    },

    likes: (terms: readonly string[], cursor: number | null, limit: number): Page<Like> => {
      const rows = all(buildLikesQuery(terms, cursor, limit));
      const authors = likeAuthors(rows);
      return toPage(
        rows,
        limit,
        (r): Like => {
          const tweetId = str(r, 'tweet_id');
          return {
            tweetId,
            author: authors.get(tweetId) ?? null,
            text: str(r, 'full_text'),
            url: strOrNull(r, 'expanded_url') ?? `https://x.com/i/status/${tweetId}`,
            removedAt: toIsoOrNull(numOrNull(r, 'removed_at')),
          };
        },
        (r) => String(num(r, 'ord')),
      );
    },

    dmConversations: (): DmConversation[] =>
      all({
        sql: 'SELECT id, is_group, participants, last_at, message_count FROM dm_conversations ORDER BY last_at DESC, id DESC',
        params: [],
      }).map(toDmConversation),

    /** 会話が存在しなければ null */
    dmMessages: (conversationId: string, cursor: KeysetCursor | null, limit: number): Page<DmMessage> | null => {
      if (get('SELECT 1 AS x FROM dm_conversations WHERE id = ?', conversationId) === undefined) return null;
      const myId = myAccountId();
      const params: SQLInputValue[] = [conversationId];
      let cond = '';
      if (cursor !== null) {
        cond = ' AND (created_at > ? OR (created_at = ? AND id > ?))';
        params.push(cursor.createdAt, cursor.createdAt, cursor.id);
      }
      params.push(limit + 1);
      const rows = all({
        sql: `SELECT id, sender_id, created_at, text, media, reactions, ${removedAtExpr('dm_messages')} FROM dm_messages
              WHERE conversation_id = ?${cond} ORDER BY created_at ASC, id ASC LIMIT ?`,
        params,
      });
      return toPage(rows, limit, (r) => toDmMessage(r, myId, accountId), (r) => encodeCursor(num(r, 'created_at'), str(r, 'id')));
    },
  };
};

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDb } from '../src/db/open.ts';
import { mergeImport } from '../src/import/merge.ts';
import { matchNotes } from '../src/import/notes.ts';
import { parseTweetItem } from '../src/import/parse.ts';
import type { RawTweet } from '../src/import/parse.ts';
import { buildMediaIndex, decodeHtmlEntities, transformAllTweets } from '../src/import/transform.ts';
import { createQueries } from '../src/server/queries.ts';
import { parseTweetFilter } from '../src/server/params.ts';

const AT = 'Sun Oct 20 08:10:51 +0000 2024';
const raw = (id: string, text: string, extra: Record<string, unknown> = {}): RawTweet =>
  parseTweetItem({ tweet: { id_str: id, created_at: AT, full_text: text, ...extra } }, 'tweets.js', 0);
const initial = (...ids: string[]) => ({ edit_info: { initial: { editTweetIds: ids } } });
const edit = (...ids: string[]) => ({ edit_info: { edit: { initialTweetId: ids[0], editControlInitial: { editTweetIds: ids } } } });

const index = buildMediaIndex([], []);
const merge = (db: DatabaseSync, g: number, tweets: RawTweet[], community: RawTweet[] = [], notes: ReadonlyMap<string, string> = new Map()): void => {
  mergeImport(db, {
    data: { tweets: transformAllTweets(tweets, [], community, index, notes), likes: [], dmConversations: [], dmMessages: [], meta: { account_id: '1' } },
    generatedAt: g, fileName: `${g}.zip`, fileSize: 1, startedAt: g, now: g,
  });
};
const queriesOf = (db: DatabaseSync) =>
  createQueries({ path: ':memory:', get: () => db, reopen: () => undefined, close: () => undefined }, '1', () => 'UTC');
const list = (db: DatabaseSync, qs = ''): string[] =>
  queriesOf(db).tweets(parseTweetFilter(new URLSearchParams(qs), 'UTC')).items.map((t) => t.id);

test('編集前の版は一覧・検索・件数から除かれ、詳細の編集履歴に出る', () => {
  const db = openDb(':memory:');
  merge(db, 1, [raw('10', '編集前テスト', initial('10', '11', '12')), raw('11', '編集中テスト', edit('10', '11', '12')), raw('12', '編集後テスト', edit('10', '11', '12')), raw('20', '別')]);
  const q = queriesOf(db);
  assert.deepEqual(list(db), ['20', '12']);
  assert.deepEqual(list(db, 'q=編集前'), []);
  assert.equal(q.meta().counts.tweets, 2);
  assert.equal(q.stats().totals.tweets, 2);
  assert.equal(q.calendar()[0]?.count, 2);
  assert.equal(q.dailyCounts(2024)[0]?.count, 2);
  const d = q.tweetDetail('12');
  assert.equal(d?.tweet.edited, true);
  assert.deepEqual(d?.otherVersions.map((t) => [t.id, t.superseded]), [['11', true], ['10', true]]);
});

test('どの版への返信も最新版の詳細に出て、返信元は最新版になる', () => {
  const db = openDb(':memory:');
  merge(db, 1, [raw('10', 'a', initial('10', '11')), raw('11', 'b', edit('10', '11')), raw('30', '返信', { in_reply_to_status_id_str: '10' })]);
  const q = queriesOf(db);
  assert.deepEqual(q.tweetDetail('11')?.replies.map((t) => t.id), ['30']);
  assert.equal(q.tweetDetail('30')?.parent?.id, '11');
});

test('初版と編集版が別のアーカイブにあっても、取り込み順によらず組になる', () => {
  for (const order of [[1, 2], [2, 1]]) {
    const db = openDb(':memory:');
    for (const g of order) merge(db, g, g === 1 ? [raw('10', 'a', initial('10'))] : [raw('11', 'b', edit('10', '11'))]);
    assert.deepEqual(list(db), ['11']);
  }
});

test('ユーザー ID だけの返信も返信に分類し、コミュニティ投稿も取り込む', () => {
  const db = openDb(':memory:');
  merge(db, 1, [raw('10', '@x やあ', { in_reply_to_user_id_str: '5' })], [raw('40', 'コミュ', { community_id_str: '9' })]);
  assert.deepEqual(list(db, 'type=reply'), ['10']);
  assert.equal(queriesOf(db).tweetDetail('40')?.tweet.communityId, '9');
});

test('長文は全文に差し替え、メンションと引用 URL を残す。絞れないものは触らない', () => {
  const tweets = [
    raw('1', '@foo A &gt; B の話 https://t.co/aaa 途中… https://t.co/qqq', {
      entities: { urls: [{ url: 'https://t.co/aaa', expanded_url: 'https://e.com/' }, { url: 'https://t.co/qqq', expanded_url: 'https://x.com/me/status/7' }] },
    }),
    raw('2', '同じ…'), raw('3', '同じ…'),
  ];
  const createdAt = '2024-10-20T08:10:51.000Z';
  const r = matchNotes([
    { createdAt, text: 'A > B の話 https://t.co/bbb 途中から先の全文', urls: [{ url: 'https://t.co/bbb', expanded: 'https://e.com/' }] },
    { createdAt, text: '同じ書き出し', urls: [] },
  ], tweets, decodeHtmlEntities);
  assert.deepEqual([...r.texts], [['1', '@foo A > B の話 https://e.com/ 途中から先の全文 https://x.com/me/status/7']]);
  assert.equal(r.unmatched, 1);
});

test('全文の無いアーカイブを取り込んでも、別のアーカイブで得た長文の全文を保つ (順不同)', () => {
  for (const order of [[1, 2], [2, 1]]) {
    const db = openDb(':memory:');
    for (const g of order) merge(db, g, [raw('10', '冒頭…')], [], g === 1 ? new Map([['10', '冒頭から続く全文']]) : new Map());
    assert.equal(queriesOf(db).tweetDetail('10')?.tweet.text, '冒頭から続く全文');
    assert.deepEqual(list(db, 'q=続く全文'), ['10']);
  }
});

test('列が足りない既存 DB を開くと、データを保ったまま列が追加される', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tav-'));
  try {
    const path = join(dir, 'a.sqlite');
    const db = openDb(path);
    merge(db, 1, [raw('10', 'a')]);
    db.exec('DROP INDEX tweets_stats2; DROP INDEX tweets_edit_group; ALTER TABLE tweets DROP COLUMN edit_group; ALTER TABLE tweets DROP COLUMN community_id; ALTER TABLE tweets DROP COLUMN is_superseded;');
    db.close();
    const again = openDb(path);
    assert.deepEqual(list(again), ['10']);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

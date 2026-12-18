import type { RawNote, RawTweet, RawUrl } from './parse.ts';

// 長文ツイートの全文は note-tweet.js に別で入っている。ツイート ID は書かれておらず
// (noteTweetId は別の採番)、tweets.js 側は途中で「…」と切れているだけなので、投稿時刻と冒頭の一致で対応付ける。

/** 投稿時刻のずれの許容幅 (tweets.js は秒精度で、最大 1 秒ずれる) */
const TOLERANCE_MS = 2000;

const TRAILING_TCO_RE = /(?:\s*https?:\/\/t\.co\/[A-Za-z0-9]+)+\s*$/;
const LEADING_MENTIONS_RE = /^(?:@[A-Za-z0-9_]{1,15}\s+)+/;
const URL_RE = /https?:\/\/[\x21-\x7e]+/g;

/** 比較用: 両ファイルで短縮 URL が違うので URL は同じ印に置き換える */
const maskUrls = (s: string): string => s.replace(URL_RE, '\u0000');

export type DecodeText = (s: string) => string;

/** 途中で切れた本文から、全文の冒頭と一致するはずの部分を取り出す */
export const comparableHead = (fullText: string, decode: DecodeText): string =>
  maskUrls(decode(fullText.replace(LEADING_MENTIONS_RE, '').replace(TRAILING_TCO_RE, ''))
    .trimEnd()
    .replace(/…$/, ''))
    .trim();

const STATUS_RE = /\/status(?:es)?\/(\d+)/;

const containsUrl = (text: string, url: string): boolean => {
  const status = STATUS_RE.exec(url)?.[1];
  return status === undefined ? text.includes(url) : new RegExp(`/status(?:es)?/${status}(?!\\d)`).test(text);
};

const expand = (text: string, urls: readonly RawUrl[]): string =>
  urls.reduce((acc, u) => (u.expanded === null ? acc : acc.split(u.url).join(u.expanded)), text);

/**
 * 表示用の全文。返信先の @メンションは note 側に無いので元の本文から補い、
 * 引用元など本文末尾にだけ付く URL も (全文に無ければ) 残す。
 */
export const composeNoteText = (tweet: RawTweet, note: RawNote): string => {
  const mentions = LEADING_MENTIONS_RE.exec(tweet.fullText)?.[0] ?? '';
  const prefix = note.text.startsWith(mentions.trim()) ? '' : mentions;
  const body = expand(note.text, note.urls).trim();
  const trailing = TRAILING_TCO_RE.exec(tweet.fullText)?.[0] ?? '';
  const extra = tweet.urls.flatMap((u) =>
    u.expanded !== null && trailing.includes(u.url) && !containsUrl(body, u.expanded) ? [u.expanded] : []);
  return [`${prefix}${body}`, ...extra].join(' ').trim();
};

export type NoteMatch = {
  /** ツイート ID → 全文 */
  readonly texts: ReadonlyMap<string, string>;
  /** 1 件に絞れず、元の本文のままにした数 */
  readonly unmatched: number;
};

export const matchNotes = (notes: readonly RawNote[], tweets: readonly RawTweet[], decode: DecodeText): NoteMatch => {
  const texts = new Map<string, string>();
  if (notes.length === 0) return { texts, unmatched: 0 };
  const timed = tweets.filter((t) => !t.fullText.startsWith('RT @')).map((t) => ({ t, at: Date.parse(t.createdAt) }));
  const claimed = new Set<string>();
  let unmatched = 0;
  for (const note of notes) {
    const at = Date.parse(note.createdAt);
    const text = maskUrls(note.text).trim();
    const stripped = text.replace(LEADING_MENTIONS_RE, '');
    const hits = timed.filter(({ t, at: tAt }) => {
      if (Math.abs(tAt - at) > TOLERANCE_MS) return false;
      const head = comparableHead(t.fullText, decode);
      return head !== '' && (text.startsWith(head) || stripped.startsWith(head));
    });
    const only = hits.length === 1 ? hits[0] : undefined;
    if (only === undefined || claimed.has(only.t.id)) {
      unmatched += 1;
      continue;
    }
    claimed.add(only.t.id);
    texts.set(only.t.id, composeNoteText(only.t, note));
  }
  return { texts, unmatched };
};

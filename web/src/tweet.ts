import type { Media, Tweet } from '../../src/shared/types.ts';
import { h, linkify, sv } from './dom.ts';
import { formatCount, formatDateTime, formatDay } from './format.ts';
import { openLightbox } from './lightbox.ts';
import { nearHash, tweetHash } from './route.ts';
import type { Scope } from './account.ts';

export type TweetCtx = Scope & {
  readonly terms: readonly string[];
};

export const originalUrl = (ctx: TweetCtx, id: string): string =>
  `https://x.com/${ctx.username ?? 'i'}/status/${encodeURIComponent(id)}`;

const renderMediaItem = (m: Media, photoUrls: readonly string[]): HTMLElement => {
  if (m.url === null) return h('div', { class: 'media-item media-missing' }, 'メディアなし');
  const url = m.url;
  if (m.type === 'photo') {
    const photoIndex = photoUrls.indexOf(url);
    // width/height は縦横比の予約用 (読み込み後に高さが変わって表示位置がずれるのを防ぐ)。表示サイズは CSS が決める
    const img = h('img', { src: url, alt: '', width: m.width, height: m.height, loading: 'lazy', decoding: 'async' });
    const btn = h('button', { type: 'button', class: 'media-item media-photo', 'aria-label': '画像を拡大', onclick: () => openLightbox(photoUrls, photoIndex) }, img);
    return btn;
  }
  const v = h('video', { src: url, preload: 'metadata', playsinline: true });
  if (m.type === 'animated_gif') {
    v.muted = true;
    v.loop = true;
    v.autoplay = true;
    v.setAttribute('muted', '');
    v.setAttribute('loop', '');
    v.setAttribute('autoplay', '');
  } else {
    v.controls = true;
  }
  return h('div', { class: `media-item media-video${m.type === 'animated_gif' ? ' media-gif' : ''}` }, v);
};

export const renderMedia = (media: readonly Media[]): HTMLElement | null => {
  if (media.length === 0) return null;
  const items = media.slice(0, 4);
  const photoUrls = items.flatMap((m) => (m.type === 'photo' && m.url !== null ? [m.url] : []));
  const single = items[0];
  const style = items.length === 1 && single && single.width && single.height && single.type !== 'photo'
    ? `aspect-ratio:${single.width}/${single.height}` : undefined;
  return h('div', { class: `media-grid media-${items.length}`, style }, items.map((m) => renderMediaItem(m, photoUrls)));
};

/** 「消失 YYYY/MM/DD」バッジ。removedAt が無ければ null */
export const removedBadge = (removedAt: string | null | undefined): HTMLElement | null =>
  removedAt
    ? h('span', { class: 'badge badge-removed', title: 'このアーカイブ以降で見つからなくなりました' }, `消失 ${formatDay(removedAt)}`)
    : null;

export type CardOptions = { readonly large?: boolean; readonly role?: 'parent' | 'reply' | 'main' | 'current' };

/** "RT @user: 本文" を投稿者と本文に分ける。形式が違えば null */
export const splitRetweet = (text: string): { readonly author: string; readonly body: string } | null => {
  const m = /^RT @([A-Za-z0-9_]{1,15}):\s*([\s\S]*)$/.exec(text);
  return m ? { author: m[1] ?? '', body: m[2] ?? '' } : null;
};

const ICONS = {
  heart: 'M12 20.5S3.5 15.4 3.5 9.2A4.7 4.7 0 0 1 12 6.4a4.7 4.7 0 0 1 8.5 2.8C20.5 15.4 12 20.5 12 20.5Z',
  retweet: 'M17 2.5l3.5 3.5L17 9.5M3.5 11V9a3 3 0 0 1 3-3h14M7 21.5L3.5 18L7 14.5M20.5 13v2a3 3 0 0 1-3 3h-14',
  trash: 'M4 6.5h16M9 6.5V4h6v2.5M6 6.5l1 13.5h10l1-13.5M10 10.5v6M14 10.5v6',
  clock: 'M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17M12 7.5V12l3 2',
  people: 'M9 4.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7M2.5 19.5c0-3.6 2.9-5.5 6.5-5.5s6.5 1.9 6.5 5.5M16 5a3 3 0 0 1 0 6M18 14.3c2.2.7 3.5 2.4 3.5 5.2',
  link: 'M10 14a4.2 4.2 0 0 0 6 0l3.2-3.2a4.2 4.2 0 0 0-6-6L11.8 6.2M14 10a4.2 4.2 0 0 0-6 0l-3.2 3.2a4.2 4.2 0 0 0 6 6l1.4-1.4',
  missing: 'M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17M6 6l12 12',
} as const;

export const icon = (name: keyof typeof ICONS): SVGElement =>
  sv('svg', { class: 'ico', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: ICONS[name] }));

/** 名前の上に出す小さな 1 行 (「〇〇さんがリツイート」と同じ見た目) */
const contextLine = (kind: 'rt' | 'deleted' | 'removed' | 'community' | 'old', name: keyof typeof ICONS, title: string | null, ...children: (Node | string)[]): HTMLElement =>
  h('div', { class: `tw-ctx tw-ctx-${kind}`, title }, icon(name), h('span', null, children));

export const removedLine = (removedAt: string): HTMLElement =>
  contextLine('removed', 'missing', `${formatDay(removedAt)} のアーカイブ以降で見つからなくなりました`, `消失 · ${formatDay(removedAt)} のアーカイブから`);

/** 削除・消失の表示。両方あるときは日時が正確な「削除」だけを出す */
const goneLine = (t: Tweet): HTMLElement | null => {
  if (t.deletedAt !== null) return contextLine('deleted', 'trash', null, `削除済み · ${formatDateTime(t.deletedAt)}`);
  if (t.removedAt !== null) {
    return removedLine(t.removedAt);
  }
  return null;
};

type Author = { readonly name: string; readonly handle: string | null; readonly href: string | null };

const me = (ctx: TweetCtx): Author => ({
  name: ctx.displayName ?? (ctx.username ? `@${ctx.username}` : '自分'),
  handle: ctx.displayName !== null ? ctx.username : null,
  href: null,
});

/** RT 元の投稿者。アーカイブには ID しか入っていない (自分自身の RT なら自分の情報を使う) */
const authorOf = (handle: string, ctx: TweetCtx): Author =>
  handle.toLowerCase() === ctx.username?.toLowerCase()
    ? me(ctx)
    : { name: `@${handle}`, handle: null, href: `https://x.com/${handle}` };

/** 日時 (前後のツイートへのリンク)。編集されたツイートには、編集履歴のある詳細画面へ飛ぶ時計マークを添える */
const dateLink = (t: Tweet, ctx: TweetCtx): HTMLElement => {
  return h('span', { class: 'tw-dates' },
    h('a', { class: 'tw-date', href: nearHash(t.id, ctx.account), title: '前後のツイートを見る' }, h('time', { datetime: t.createdAt }, formatDateTime(t.createdAt))),
    t.edited ? h('a', { class: 'tw-edited', href: tweetHash(t.id, ctx.account), title: '編集済み (編集履歴を見る)', 'aria-label': '編集済み (編集履歴を見る)' }, icon('clock')) : null);
};

const byline = (a: Author, date: HTMLElement | null): HTMLElement =>
  h('div', { class: 'tw-byline' },
    a.href ? h('a', { class: 'tw-name', href: a.href, target: '_blank', rel: 'noopener noreferrer' }, a.name) : h('span', { class: 'tw-name' }, a.name),
    a.handle ? h('span', { class: 'tw-handle' }, `@${a.handle}`) : null,
    date ? h('span', { class: 'tw-when' }, a.handle ? '· ' : null, date) : null);

/** 引用元を中身で表示するとき、本文からその URL を取り除く */
export const stripStatusUrl = (text: string, id: string): string =>
  text.replace(new RegExp(`\\s*https?://(?:www\\.|mobile\\.)?(?:twitter|x)\\.com/(?:i/web|[A-Za-z0-9_]+)/status(?:es)?/${id}(?!\\d)(?:[/?#][\\x21-\\x7e]*)?`, 'g'), '').trim();

/** 引用元 (アーカイブ内にある自分のツイート) */
const renderQuoted = (q: Tweet, ctx: TweetCtx): HTMLElement =>
  h('div', { class: 'tw-quoted', 'data-id': q.id },
    goneLine(q),
    h('div', { class: 'tw-head' }, byline(me(ctx), dateLink(q, ctx))),
    q.text ? h('p', { class: 'tw-text' }, linkify(q.text, ctx.terms)) : null,
    renderMedia(q.media));

const stat = (name: 'heart' | 'retweet', label: string, n: number): HTMLElement =>
  h('span', { class: 'tw-stat', title: label, 'aria-label': `${label} ${formatCount(n)}` }, icon(name), n > 0 ? formatCount(n) : null);

/** それ自体に動作がある要素 (リンク・ボタン・画像・動画)。ここを押したときは詳細へ飛ばさない */
const INTERACTIVE = 'a, button, video, .media-grid';

/** カードの余白や本文を押したら詳細へ。引用元の枠の中なら引用元の詳細へ */
const openDetail = (card: HTMLElement, ctx: TweetCtx) => (e: Event): void => {
  if (!(e instanceof MouseEvent) || !(e.target instanceof Element) || e.target.closest(INTERACTIVE)) return;
  // 本文を選択するためのドラッグは除く
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.containsNode(card, true)) return;
  const id = e.target.closest<HTMLElement>('[data-id]')?.dataset['id'];
  if (id === undefined) return;
  const hash = tweetHash(id, ctx.account);
  if (e.ctrlKey || e.metaKey) window.open(hash, '_blank', 'noopener');
  else location.hash = hash;
};

export const renderTweet = (t: Tweet, ctx: TweetCtx, opts: CardOptions = {}): HTMLElement => {
  const rt = t.isRetweet ? splitRetweet(t.text) : null;
  const author = rt ? authorOf(rt.author, ctx) : me(ctx);
  const fullText = rt ? rt.body : t.text;
  const text = t.quoted ? stripStatusUrl(fullText, t.quoted.id) : fullText;

  const card = h('article', { class: `tweet${opts.large ? ' tweet-large' : ''}${opts.role ? ` tweet-${opts.role}` : ''}`, 'data-id': t.id },
    goneLine(t),
    t.superseded ? contextLine('old', 'clock', null, '編集前の版') : null,
    t.communityId !== null ? contextLine('community', 'people', null, 'コミュニティへの投稿') : null,
    // アーカイブの日時は RT した日時なので、元ツイートの日時に見えないようこの行に出す
    t.isRetweet ? contextLine('rt', 'retweet', null, `${me(ctx).name}さんがリツイート · `, dateLink(t, ctx)) : null,
    h('div', { class: 'tw-main' },
      h('div', { class: 'tw-head' },
        byline(author, t.isRetweet ? null : dateLink(t, ctx)),
        // 削除済みは X 側に残っていないのでリンクを出さない
        t.deletedAt === null
          ? h('a', { class: 'tw-ext', href: originalUrl(ctx, t.id), target: '_blank', rel: 'noopener noreferrer', title: 'X で開く' }, 'X ↗')
          : null),
      t.replyTo
        ? h('div', { class: 'tw-reply' }, h('a', { href: tweetHash(t.replyTo.id, ctx.account) }, t.replyTo.screenName ? `返信先: @${t.replyTo.screenName}さん` : '返信元のツイート'))
        : null,
      text ? h('p', { class: 'tw-text' }, linkify(text, ctx.terms)) : null,
      renderMedia(t.media),
      t.quoted ? renderQuoted(t.quoted, ctx) : null,
      // RT の件数はアーカイブに正しく入らないので、値があるときだけ出す
      t.isRetweet && t.favoriteCount === 0 && t.retweetCount === 0
        ? null
        : h('div', { class: 'tw-stats' }, stat('retweet', 'リツイート', t.retweetCount), stat('heart', 'いいね', t.favoriteCount))));
  // 詳細画面の本体はすでに詳細なので押しても動かさない (引用元の枠は飛べる)
  card.addEventListener('click', openDetail(card, ctx));
  return card;
};

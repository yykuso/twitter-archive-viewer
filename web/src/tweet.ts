import type { Media, Tweet } from '../../src/shared/types.ts';
import { h, linkify } from './dom.ts';
import { formatCount, formatDateTime, formatDay } from './format.ts';
import { openLightbox } from './lightbox.ts';
import { tweetHash } from './route.ts';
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
    const img = h('img', { src: url, alt: '', loading: 'lazy', decoding: 'async' });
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

export type CardOptions = { readonly large?: boolean; readonly role?: 'parent' | 'reply' | 'main' };

/** "RT @user: 本文" を投稿者と本文に分ける。形式が違えば null */
export const splitRetweet = (text: string): { readonly author: string; readonly body: string } | null => {
  const m = /^RT @([A-Za-z0-9_]{1,15}):\s*([\s\S]*)$/.exec(text);
  return m ? { author: m[1] ?? '', body: m[2] ?? '' } : null;
};

/** 削除・消失を示すカード上部の帯。両方あるときは日時が正確な「削除」だけを出す */
const goneStrip = (t: Tweet): HTMLElement | null => {
  if (t.deletedAt !== null) {
    return h('div', { class: 'tw-gone' }, h('strong', null, '🗑 削除済み'), h('span', null, `${formatDateTime(t.deletedAt)} に削除`));
  }
  if (t.removedAt !== null) {
    return h('div', { class: 'tw-gone', title: 'このアーカイブ以降で見つからなくなりました' },
      h('strong', null, '消失'), h('span', null, `${formatDay(t.removedAt)} のアーカイブから見つからない`));
  }
  return null;
};

const stat = (icon: string, n: number, hideZero: boolean): HTMLElement | null =>
  hideZero && n === 0 ? null : h('span', null, `${icon} ${formatCount(n)}`);

export const renderTweet = (t: Tweet, ctx: TweetCtx, opts: CardOptions = {}): HTMLElement => {
  const rt = t.isRetweet ? splitRetweet(t.text) : null;
  const goneClass = t.deletedAt !== null ? ' tweet-deleted' : t.removedAt !== null ? ' tweet-removed' : '';

  const header = h('div', { class: 'tw-head' },
    t.isRetweet ? h('span', { class: 'tw-rt-label' }, '🔁 リツイート') : null,
    h('a', { class: 'tw-date', href: tweetHash(t.id, ctx.account) }, h('time', { datetime: t.createdAt }, formatDateTime(t.createdAt))),
    // 削除済みは X 側に残っていないのでリンクを出さない
    t.deletedAt === null
      ? h('a', { class: 'tw-ext', href: originalUrl(ctx, t.id), target: '_blank', rel: 'noopener noreferrer', title: 'X で開く' }, 'X ↗')
      : null);

  const reply = t.replyTo
    ? h('div', { class: 'tw-reply' },
        h('a', { href: tweetHash(t.replyTo.id, ctx.account) }, t.replyTo.screenName ? `↩ @${t.replyTo.screenName} への返信` : '↩ 返信'))
    : null;

  const text = rt ? rt.body : t.text;
  const body = [
    text ? h('p', { class: 'tw-text' }, linkify(text, ctx.terms)) : null,
    renderMedia(t.media),
  ];
  const stats = [stat('♥', t.favoriteCount, t.isRetweet), stat('🔁', t.retweetCount, t.isRetweet)];

  return h('article', { class: `tweet${goneClass}${opts.large ? ' tweet-large' : ''}${opts.role ? ` tweet-${opts.role}` : ''}`, 'data-id': t.id },
    goneStrip(t),
    header,
    reply,
    rt ? h('div', { class: 'tw-quote' }, h('div', { class: 'tw-author' }, linkify(`@${rt.author}`, ctx.terms)), body) : body,
    stats.some((s) => s !== null) ? h('div', { class: 'tw-stats' }, stats) : null);
};

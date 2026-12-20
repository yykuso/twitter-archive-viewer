import type { Like } from '../../src/shared/types.ts';
import { fetchLikes } from './api.ts';
import { h, linkify, termsOf } from './dom.ts';
import { createFeed, type Feed } from './feed.ts';
import { likesHash } from './route.ts';
import { formatDateTime, splitTrailingLinks, tweetIdTime } from './format.ts';
import { icon, removedLine } from './tweet.ts';
import type { View } from './timeline.ts';
import type { Scope } from './account.ts';

export type LikesView = View & { readonly update: (q: string) => void };

/** アーカイブのいいねには本文と ID しか無い。投稿者はサーバーが手元のデータから求めたもの (不明なら null)、日時は ID から求める */
const renderLike = (l: Like, terms: readonly string[]): HTMLElement => {
  const at = tweetIdTime(l.tweetId);
  const { body, links } = splitTrailingLinks(l.text);
  return h('article', { class: 'tweet like' },
    l.removedAt !== null ? removedLine(l.removedAt) : null,
    h('div', { class: 'tw-main' },
      h('div', { class: 'tw-head' },
        h('span', { class: 'like-mark', role: 'img', 'aria-label': 'いいね' }, icon('heart')),
        l.author !== null
          ? h('a', { class: 'tw-name', href: `https://x.com/${l.author}`, target: '_blank', rel: 'noopener noreferrer' }, `@${l.author}`)
          : h('span', { class: 'like-unknown', title: 'アーカイブに投稿者の情報がありません' }, '投稿者不明'),
        at ? h('time', { class: 'tw-when', datetime: at, title: 'ツイートの投稿日時' }, formatDateTime(at)) : h('span', { class: 'tw-when' }, '投稿日時不明'),
        h('a', { class: 'tw-ext', href: l.url, target: '_blank', rel: 'noopener noreferrer', title: 'X で開く' }, 'X ↗')),
      body ? h('p', { class: 'tw-text' }, linkify(body, terms)) : null,
      links.length > 0
        ? h('div', { class: 'like-links' }, links.map((u, i) =>
          h('a', { class: 'like-link', href: u, target: '_blank', rel: 'noopener noreferrer', title: u }, icon('link'), `画像・リンク${links.length > 1 ? ` ${i + 1}` : ''}`)))
        : null));
};

export const createLikes = (scope: Scope, initialQ: string): LikesView => {
  let q = initialQ;
  let feed: Feed | null = null;
  const host = h('div', { class: 'feed-host' });
  const search = h('input', { type: 'search', class: 'search', placeholder: 'いいねを検索 (Enter)', 'aria-label': 'いいねを検索', enterkeyhint: 'search', autocomplete: 'off' });
  search.value = initialQ;

  const navigate = (): void => {
    const hash = likesHash(search.value.trim(), scope.account);
    if (location.hash !== hash) location.hash = hash;
  };
  // 入力中は検索しない (IME 変換中の Enter も無視)。Enter で確定、または空にしたときだけ検索する
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) navigate(); });
  search.addEventListener('input', () => { if (search.value === '') navigate(); });

  const mount = (query: string): void => {
    feed?.destroy();
    const terms = termsOf(query);
    feed = createFeed<Like>({
      mode: 'scroll',
      emptyText: '該当なし',
      load: (cursor) => fetchLikes(scope.account, query || undefined, cursor),
      render: (l) => renderLike(l, terms),
    });
    host.replaceChildren(feed.el);
  };
  mount(initialQ);

  return {
    el: h('section', { class: 'view view-likes' }, h('div', { class: 'toolbar' }, h('div', { class: 'search-row' }, search)), host),
    update: (next) => {
      if (next === q) return;
      q = next;
      if (document.activeElement !== search) search.value = next;
      mount(next);
      window.scrollTo(0, 0);
    },
    destroy: () => feed?.destroy(),
  };
};

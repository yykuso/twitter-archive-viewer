import type { Tweet } from '../../src/shared/types.ts';
import { fetchTweetDetail } from './api.ts';
import { h } from './dom.ts';
import { errorBox, spinner } from './feed.ts';
import { nearHash } from './route.ts';
import type { View } from './timeline.ts';
import type { Scope } from './account.ts';
import { renderTweet } from './tweet.ts';

export const createDetail = (scope: Scope, id: string): View => {
  const body = h('div', { class: 'detail-body' });
  const el = h('section', { class: 'view view-detail' },
    h('div', { class: 'subhead' }, h('button', { type: 'button', class: 'btn', onclick: () => history.back() }, '← 戻る'), h('span', null, 'ツイート')),
    body);
  const ctx = { ...scope, terms: [] as string[] };
  let alive = true;

  const load = (): void => {
    body.replaceChildren(spinner());
    fetchTweetDetail(scope.account, id).then((d) => {
      if (!alive) return;
      const card = (t: Tweet, role: 'parent' | 'main' | 'reply'): HTMLElement => renderTweet(t, ctx, { large: role === 'main', role });
      body.replaceChildren(
        d.parent ? card(d.parent, 'parent') : '',
        card(d.tweet, 'main'),
        h('div', { class: 'detail-actions' }, h('a', { class: 'btn', href: nearHash(d.tweet.id, scope.account) }, '前後のツイートを見る')),
        d.otherVersions.length > 0 ? h('h2', { class: 'section-title' }, `編集履歴 (ほかの版 ${d.otherVersions.length}件)`) : '',
        ...d.otherVersions.map((v) => card(v, 'reply')),
        d.replies.length > 0 ? h('h2', { class: 'section-title' }, `返信 (${d.replies.length})`) : '',
        ...d.replies.map((r) => card(r, 'reply')));
    }).catch((e: unknown) => {
      if (!alive) return;
      console.error(`[detail] load failed for tweet ${id}`, e);
      body.replaceChildren(errorBox(e instanceof Error ? e.message : String(e), load));
    });
  };
  load();
  return { el, destroy: () => { alive = false; } };
};

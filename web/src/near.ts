import type { Tweet } from '../../src/shared/types.ts';
import type { Scope } from './account.ts';
import { fetchTweetDetail, fetchTweets } from './api.ts';
import { h } from './dom.ts';
import { errorBox, spinner } from './feed.ts';
import { dayKey } from './format.ts';
import { timelineHash } from './route.ts';
import type { View } from './timeline.ts';
import { renderTweet } from './tweet.ts';

const FIRST = 10;
const MORE = 20;
/** 固定表示のヘッダーと「戻る」の行に隠れない高さ */
const HEADER_GAP = 112;

/**
 * 前後のツイート。一覧と同じく新しいものを上に並べ、基準のツイートを強調して中央に出す。上下に読み足せる。
 * 一覧 API のカーソルは「時刻_ID」なので、基準のツイートから両方向へそのままたどれる (日付はまたぐ)。
 */
export const createNear = (scope: Scope, id: string): View => {
  const ctx = { ...scope, terms: [] as string[] };
  const dayHost = h('span', { class: 'near-day' });
  const body = h('div', { class: 'near' });
  const el = h('section', { class: 'view view-near' },
    h('div', { class: 'subhead' },
      h('button', { type: 'button', class: 'btn', onclick: () => history.back() }, '← 戻る'), h('span', null, '前後のツイート'), dayHost),
    body);
  let alive = true;

  const createSide = (base: Tweet, here: HTMLElement, dir: 'newer' | 'older') => {
    const list = h('div', null);
    const status = h('div', { class: 'near-status' });
    let cursor = `${Date.parse(base.createdAt)}_${base.id}`;

    const load = async (limit: number): Promise<void> => {
      // 読み足しではボタンを残して無効にする (高さが変わると見ている位置がずれる)
      const btn = status.querySelector<HTMLButtonElement>(':scope > .btn-wide');
      if (btn) {
        btn.disabled = true;
        btn.textContent = '読み込み中…';
      } else {
        status.replaceChildren(spinner());
      }
      try {
        const page = await fetchTweets(scope.account, { order: dir === 'newer' ? 'asc' : 'desc', cursor, limit: String(limit) });
        if (!alive) return;
        const cards = page.items.map((t) => renderTweet(t, ctx));
        // 上に足すときは、見ている位置がずれないよう増えた分だけスクロールする
        const before = here.getBoundingClientRect().top;
        if (dir === 'newer') list.prepend(...cards.reverse());
        else list.append(...cards);
        const next = page.nextCursor;
        if (next === null) {
          status.replaceChildren();
        } else {
          cursor = next;
          status.replaceChildren(h('button', { type: 'button', class: 'btn btn-wide', onclick: () => void load(MORE) },
            dir === 'newer' ? '↑ もっと新しいツイート' : '↓ もっと古いツイート'));
        }
        if (dir === 'newer' && el.isConnected) window.scrollBy(0, here.getBoundingClientRect().top - before);
      } catch (e) {
        if (!alive) return;
        console.error(`[near] load failed (${dir}) for tweet ${base.id}`, e);
        status.replaceChildren(errorBox(e instanceof Error ? e.message : String(e), () => void load(limit)));
      }
    };
    return { el: dir === 'newer' ? h('div', null, status, list) : h('div', null, list, status), load };
  };

  const start = async (): Promise<void> => {
    body.replaceChildren(spinner());
    try {
      const { tweet } = await fetchTweetDetail(scope.account, id);
      if (!alive) return;
      const day = dayKey(tweet.createdAt);
      dayHost.replaceChildren(h('a', { href: timelineHash({ from: day, to: day }, scope.account) }, 'この日だけを一覧で見る'));
      const here = renderTweet(tweet, ctx, { role: 'current' });
      here.setAttribute('aria-current', 'true');
      const newer = createSide(tweet, here, 'newer');
      const older = createSide(tweet, here, 'older');
      body.replaceChildren(newer.el, here, older.el);
      await Promise.all([newer.load(FIRST), older.load(FIRST)]);
      if (alive && el.isConnected) {
        // 中央に出す。画面より縦長なら先頭がヘッダーに隠れない位置にする
        const { top, height } = here.getBoundingClientRect();
        window.scrollBy(0, top - Math.max(HEADER_GAP, (window.innerHeight - height) / 2));
      }
    } catch (e) {
      if (!alive) return;
      console.error(`[near] load failed for tweet ${id}`, e);
      body.replaceChildren(errorBox(e instanceof Error ? e.message : String(e), () => void start()));
    }
  };
  void start();
  return { el, destroy: () => { alive = false; } };
};

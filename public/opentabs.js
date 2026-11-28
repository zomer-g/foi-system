// Open cases as tabs, like a browser: every case you open gets a tab under the header, so you can jump between
// several requests and close only the ones you are done with. Closing the tab you are on moves to its neighbour,
// and closing the last one returns to "בקשות קיימות".
// Only ids and case numbers are kept (sessionStorage, gone when the app closes); subjects stay in memory.

import { $, $$, h, render } from './lib.js';

const KEY = 'foi-tabs';
const MAX = 12;
const HOME = '#/foi/requests';

const load = () => { try { return JSON.parse(sessionStorage.getItem(KEY)) || []; } catch { return []; } };
const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify(tabs.map(({ id, num }) => ({ id, num })))); } catch { /* private mode */ } };
let tabs = load();

const activeId = () => (/^#\/case\/(\w+)/.exec(location.hash) || [])[1] || null;

// called by the case view once the case is loaded
export function openTab(c) {
  let t = tabs.find((x) => x.id === c.Id);
  if (!t) {
    t = { id: c.Id };
    tabs.push(t);
    // over the limit: drop the oldest tab that is not the one being opened
    if (tabs.length > MAX) tabs.splice(tabs.findIndex((x) => x !== t), 1);
  }
  Object.assign(t, { num: c.CaseNumber, title: c.Subject || '' });
  save();
  draw();
}

function close(id) {
  const i = tabs.findIndex((x) => x.id === id);
  if (i < 0) return;
  tabs.splice(i, 1);
  save();
  if (activeId() === id) {
    const next = tabs[i] || tabs[i - 1];
    location.replace(next ? `#/case/${next.id}` : HOME); // replace: "back" does not reopen a closed tab
  }
  draw();
}

function closeAll() {
  const onTab = !!activeId() && tabs.some((x) => x.id === activeId());
  tabs = [];
  save();
  if (onTab) location.replace(HOME);
  draw();
}

export function draw() {
  const bar = $('#opentabs');
  if (!bar) return;
  const on = activeId();
  bar.hidden = !tabs.length || location.hash.startsWith('#/login');
  if (bar.hidden) { bar.textContent = ''; return; }
  bar.style.top = `${$('.top')?.offsetHeight || 0}px`; // right under the sticky header
  render(bar, h`<div class="opentabs-row" role="tablist" aria-label="בקשות פתוחות">
    ${tabs.map((t) => h`<div class="otab ${t.id === on ? 'on' : ''}" role="presentation">
      <a href="#/case/${t.id}" role="tab" aria-selected="${t.id === on ? 'true' : 'false'}" title="${t.title || ''}"><span class="ltr num">#${t.num || '…'}</span>${t.title ? h`<span class="ttl">${t.title}</span>` : ''}</a>
      <button type="button" class="x" data-close="${t.id}" aria-label="סגירת #${t.num || ''}">×</button></div>`)}
    ${tabs.length > 1 ? h`<button type="button" class="closeall" data-closeall>סגירת הכל</button>` : ''}</div>`);
  $$('[data-close]', bar).forEach((b) => b.addEventListener('click', () => close(b.dataset.close)));
  $('[data-closeall]', bar)?.addEventListener('click', closeAll);
  $('.otab.on', bar)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

window.addEventListener('hashchange', draw);

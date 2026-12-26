// The hash selects a view. Query parameters describe the indicators and replay date.
let dashboardSearch;
export function saveDashboardURL(url) {
  try {
    history.replaceState(null, '', url);
    dashboardSearch = location.search;
  } catch { /* file: URLs can restrict changes to the query string */ }
}

export function initNavigation({ $, $$, onView }) {
  const groups = $$('.sub-nav');
  const tabs = $$('.sub-nav a');
  const mainLinks = $$('.top-nav a');
  const panels = $$('#main > section[id]');
  const context = $$('[data-for]');
  const originalTitle = document.title;
  let activeHash;
  dashboardSearch = location.search;

  function visit(initial = false) {
    // Historical industry bookmarks now open broad-fund research.
    const url = new URL(location.href);
    if (['#snapshots','#constraints'].includes(url.hash)) url.hash = '#calibration';
    if (url.searchParams.get('metric') === 'tr') url.searchParams.delete('metric');
    if (url.hash === '#exposure') url.hash = '#research';
    if (url.searchParams.has('scope')) url.searchParams.delete('scope');
    if (url.href !== location.href) saveDashboardURL(url);
    activeHash = location.hash;
    const anchor = url.hash.slice(1);
    if (!initial && anchor === 'main') return;
    const target = $(anchor);
    const panel = target?.closest('#main > section[id]');
    const id = panel && panel.id !== 'margin' ? panel.id : 'trend';
    const tab = tabs.find(link => link.hash === '#'+id);
    const nav = tab.closest('nav');
    const group = nav.querySelector('a').hash;
    for (const item of groups) item.hidden = item !== nav;
    for (const link of [...mainLinks, ...tabs]) link.removeAttribute('aria-current');
    mainLinks.find(link => link.hash === group).setAttribute('aria-current','page');
    tab.setAttribute('aria-current','page');
    if ($('etfDialog').open) $('etfDialog').close();
    for (const item of panels) item.hidden = item.id !== id && !(id === 'trend' && item.id === 'margin');
    for (const item of context) item.hidden = !item.dataset.for.split(' ').includes(id);
    document.documentElement.dataset.view = id;
    document.title = id === 'trend' ? originalTitle : tab.textContent+' · '+originalTitle;
    onView(id);

    // Match old links to the two nested targets, including on delayed JSON load.
    const deep = anchor === 'margin' || anchor === 'marginMethod';
    if (anchor === 'marginMethod') target.open = true;
    if (!initial && !document.activeElement?.closest('nav')) $('main').focus({preventScroll:true});
    if (deep) target.scrollIntoView({block:'start', behavior:'instant'});
    else window.scrollTo({top:0, behavior:'instant'});
  }

  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  window.addEventListener('popstate', () => {
    // Keep the current filters when moving back and forward between views.
    if (location.search !== dashboardSearch) {
      const url = new URL(location.href);
      url.search = dashboardSearch;
      saveDashboardURL(url);
      // A history entry with a different query may emit popstate alone.
      visit();
    }
  });
  window.addEventListener('hashchange', () => { if (location.hash !== activeHash) visit(); });
  document.addEventListener('click', ev => {
    const link = ev.target.closest('a[href^="#"]');
    if (!link || ev.defaultPrevented || ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
    if (link.hash === '#main') {
      ev.preventDefault();
      $('main').focus({preventScroll:true});
      $('main').scrollIntoView();
    } else if (link.hash === location.hash) {
      ev.preventDefault();
      visit();
    }
  });
  visit(true);
}

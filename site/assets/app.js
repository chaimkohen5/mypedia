// Client-side wiki-link resolution + summary popover + static search.
// A [[target]] span becomes a blue link only if the target exists in the
// manifest shards; otherwise it stays plain text. When a new article is
// published, only the manifest changes and old pages light up on next load.
(function () {
  'use strict';
  var base = document.body.dataset.base || '';
  var MANIFEST_SHARDS = 32;
  var SEARCH_SHARDS = 16;

  // FNV-1a over UTF-16 code units; identical to build.mjs.
  function fnv(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  var shardCache = {};
  function loadShard(n) {
    if (!shardCache[n]) {
      shardCache[n] = fetch(base + 'data/manifest-' + n + '.json')
        .then(function (r) { return r.ok ? r.json() : {}; })
        .catch(function () { return {}; });
    }
    return shardCache[n];
  }

  var pop = document.getElementById('wl-pop');
  var popFor = null; // link element the popover is currently attached to
  var hideTimer = null;

  function hidePop() {
    pop.hidden = true;
    popFor = null;
  }
  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hidePop, 250);
  }
  function showPop(link) {
    clearTimeout(hideTimer);
    popFor = link;
    pop.innerHTML = '';
    var title = document.createElement('div');
    title.className = 'pop-title';
    title.textContent = link.dataset.title;
    var summary = document.createElement('div');
    summary.className = 'pop-summary';
    summary.textContent = link.dataset.summary || '';
    var open = document.createElement('a');
    open.className = 'pop-open';
    open.href = link.href;
    open.textContent = 'פתח ערך ←';
    pop.append(title, summary, open);
    pop.hidden = false;
    var r = link.getBoundingClientRect();
    var pw = pop.offsetWidth;
    var x = Math.min(Math.max(8, r.left + window.scrollX), window.scrollX + document.documentElement.clientWidth - pw - 8);
    pop.style.left = x + 'px';
    pop.style.top = (r.bottom + window.scrollY + 6) + 'px';
  }
  pop.addEventListener('mouseenter', function () { clearTimeout(hideTimer); });
  pop.addEventListener('mouseleave', scheduleHide);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') hidePop(); });
  document.addEventListener('click', function (e) {
    if (!pop.hidden && !pop.contains(e.target) && e.target !== popFor) hidePop();
  });

  function upgrade(span, slug, summary) {
    var a = document.createElement('a');
    a.className = 'wl';
    a.href = base + 'a/' + slug + '.html';
    a.textContent = span.textContent;
    a.dataset.title = span.dataset.target;
    a.dataset.summary = summary || '';
    // Desktop: hover/focus shows the summary.
    a.addEventListener('mouseenter', function () { showPop(a); });
    a.addEventListener('mouseleave', scheduleHide);
    a.addEventListener('focus', function () { showPop(a); });
    a.addEventListener('blur', scheduleHide);
    // Touch: first tap shows the summary, second tap navigates.
    a.addEventListener('click', function (e) {
      var touch = window.matchMedia('(hover: none)').matches;
      if (touch && popFor !== a) {
        e.preventDefault();
        showPop(a);
      }
    });
    span.replaceWith(a);
  }

  var spans = Array.prototype.slice.call(document.querySelectorAll('span.wl[data-target]'));
  if (spans.length) {
    var needed = {};
    spans.forEach(function (s) { needed[fnv(s.dataset.target) % MANIFEST_SHARDS] = true; });
    Object.keys(needed).forEach(function (n) {
      loadShard(n).then(function (shard) {
        spans.forEach(function (s) {
          if (fnv(s.dataset.target) % MANIFEST_SHARDS !== Number(n)) return;
          var hit = shard[s.dataset.target];
          if (hit) upgrade(s, hit[0], hit[1]);
          // Missing target: leave as plain text (no red link).
        });
      });
    });
  }

  // --- Static search (loads full-text shards on first use) ---
  var form = document.getElementById('search-form');
  if (form) {
    var input = document.getElementById('search-q');
    var status = document.getElementById('search-status');
    var results = document.getElementById('search-results');
    var indexPromise = null;
    function loadIndex() {
      if (!indexPromise) {
        var jobs = [];
        for (var i = 0; i < SEARCH_SHARDS; i++) {
          jobs.push(fetch(base + 'data/search-' + i + '.json').then(function (r) { return r.json(); }).catch(function () { return []; }));
        }
        indexPromise = Promise.all(jobs).then(function (parts) { return parts.flat(); });
      }
      return indexPromise;
    }
    function runSearch(q) {
      q = q.trim();
      results.innerHTML = '';
      if (!q) { status.textContent = ''; return; }
      status.textContent = 'מחפש…';
      loadIndex().then(function (index) {
        var scored = [];
        index.forEach(function (e) {
          var score = 0;
          if (e.t === q) score += 100;
          else if (e.t.indexOf(q) >= 0) score += 50;
          if (e.s.indexOf(q) >= 0) score += 20;
          if (e.b.indexOf(q) >= 0) score += 5;
          if (score) scored.push([score, e]);
        });
        scored.sort(function (x, y) { return y[0] - x[0]; });
        var top = scored.slice(0, 50);
        status.textContent = top.length ? 'נמצאו ' + scored.length + ' תוצאות' : 'לא נמצאו תוצאות';
        top.forEach(function (pair) {
          var e = pair[1];
          var li = document.createElement('li');
          var a = document.createElement('a');
          a.href = base + 'a/' + e.u + '.html';
          a.textContent = e.t;
          var p = document.createElement('div');
          p.className = 'meta';
          p.textContent = e.s;
          li.append(a, p);
          results.appendChild(li);
        });
      });
    }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      history.replaceState(null, '', '?q=' + encodeURIComponent(input.value));
      runSearch(input.value);
    });
    var initial = new URLSearchParams(location.search).get('q');
    if (initial) { input.value = initial; runSearch(initial); }
  }
})();

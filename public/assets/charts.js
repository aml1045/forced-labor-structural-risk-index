/* FLSRI data charts. Six charts kept on the dataviz proposal page, ported onto their site pages:
   scatter + rank certainty (Rankings), domain profile (Profiles), world regions (Home), coverage (Limitations),
   momentum (For policymakers). Plain SVG + DOM, no libraries. Every number is computed in the browser from the
   site's own data files (scores.json, domains.json, trends.json, regions.json); nothing is copied in.
   Rules carried over from the proposal: plain-question title, a one-sentence answer computed from the data,
   detail on hover, missing data shown as "no data" (never 0). Labels go in with textContent only.
   Each chart runs only if its [data-chart] host is on the page. */
(() => {
  const NS = 'http://www.w3.org/2000/svg';
  const base = location.pathname.includes('/pages/') ? '../' : '';
  const need = name => !!document.querySelector(`[data-chart="${name}"]`);
  if (!['scatter', 'profile', 'bands', 'regions', 'coverage', 'momentum'].some(need)) return;

  const get = (p, opt) => fetch(base + 'data/' + p).then(r => { if (!r.ok) throw new Error(p); return r.json(); }).catch(e => { if (opt) return null; throw e; });
  const wantTrends = need('momentum'), wantRegions = need('scatter') || need('regions');
  Promise.all([get('scores.json'), get('domains.json'), wantTrends ? get('trends.json', true) : null, wantRegions ? get('regions.json', true) : null])
    .then(([S, D, T, G]) => run(model(S, D, T, G)))
    .catch(err => document.querySelectorAll('[data-chart]').forEach(el => { el.textContent = 'This chart could not load its data.'; console.warn(err); }));

  /* ---------- one compact record per country, from the site's data files ---------- */
  function model(S, D, T, G) {
    const first = D[Object.keys(D)[0]], slugs = Object.keys(first);
    const PH = { Recruitment: 'R', Exploitation: 'E' };
    const domains = slugs.map(s => ({ s, l: first[s].label, p: PH[first[s].phase] || 'M' }));
    const TR = { improving: 'b', stable: 's', deteriorating: 'w' };
    const countries = S.countries.map(c => {
      const dd = D[c.iso3] || {}, tt = (T && T.countries && T.countries[c.iso3]) || {};
      return {
        i: c.iso3, n: c.name, s: !!c.scored, c: c.composite, R: c.R, E: c.E, k: c.rank,
        p5: c.rank_p5, p95: c.rank_p95, ts: c.tier_stability, lc: !!c.low_confidence,
        g: G && G.countries ? G.countries[c.iso3] || null : null,
        d: slugs.map(s => dd[s] && dd[s].scored && dd[s].score != null ? dd[s].score : null),
        q: slugs.map(s => !dd[s] || !dd[s].scored || dd[s].score == null ? 2 : dd[s].low_conf ? 1 : 0),
        t: slugs.map(s => (tt[s] && TR[tt[s].class]) || 'n')
      };
    });
    return { countries, domains, meta: S.meta, regions: G && G.regions ? G.regions : null, trendsOk: !!(T && T.countries) };
  }

  function run(FL) {
    const C = FL.countries, SC = C.filter(c => c.s), DOM = FL.domains, CUT = FL.meta.tier_cuts || [0.281, 0.402], NSC = SC.length, NALL = C.length;
    const UNC = FL.meta.uncertainty || {};
    const BY = Object.fromEntries(C.map(c => [c.i, c]));
    const REG = FL.regions || {}, REGK = Object.keys(REG);
    const tierOf = v => v >= CUT[1] ? 'hi' : v >= CUT[0] ? 'mid' : 'lo';
    const TIER = { hi: 'Higher-risk tier', mid: 'Middle tier', lo: 'Lower tier' };
    const TCOL = { hi: 'var(--r6)', mid: 'var(--r4)', lo: 'var(--r2)' };
    const f2 = v => v == null ? 'no data' : v.toFixed(2);
    const cnt = n => n ? String(n) : 'none';
    const STAGE = {
      R: ['Recruitment stage', 'What makes people easy to recruit into forced labor'],
      E: ['Exploitation stage', 'What keeps people trapped once they are working'],
      M: ['Monetization', 'A separate lens on how profits move; not part of the score']
    };
    // what each domain measures, in practical terms (written from the site's indicator list)
    const PLAIN = {
      'economic-precarity': 'How many people live in poverty or in insecure, informal work',
      'debt-financialized-dependency': 'How many people have no bank account or must borrow informally',
      'constrained-mobility': 'How hard it is to travel, move or leave the country legally',
      'ascriptive-exclusion': 'How much of the population is shut out of power because of ethnicity',
      'legal-non-recognition': 'How many people lack a birth record or citizenship',
      'gender-structuring': 'How much law and custom keep women out of paid work or limit where they can go',
      'age-childhood-structuring': 'How common child labor, child marriage and missed schooling are',
      'structural-disruption': 'How much disasters, climate stress, conflict and displacement uproot people',
      'foreclosed-exit-structural': 'How hard it is for workers to leave a bad job or get help (few labor inspectors, weak unions)',
      'economic-structure-demand': 'How much work sits in hazardous, informal or single-export sectors',
      'state-production-of-unfreedom': 'How common bribery and patronage are, and whether visas tie workers to one employer',
      'domain-a-transnational-concealment': 'How easily profits can be hidden across borders',
      'domain-b-cash-informal-retention': 'How much of the economy runs on cash, outside banks'
    };
    const plain = d => PLAIN[d.s] || d.l;

    const s = (tag, a = {}, p) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); if (p) p.appendChild(e); return e; };
    const h = (tag, cls, p, t) => { const e = document.createElement(tag); if (cls) e.className = cls; if (t != null) e.textContent = t; if (p) p.appendChild(e); return e; };
    const txt = (p, x, y, t, cls, a = {}) => { const e = s('text', Object.assign({ x, y, class: cls }, a), p); e.textContent = t; return e; };
    const setTake = (name, parts) => { const el = document.querySelector(`[data-take="${name}"]`); if (!el) return; el.replaceChildren(); parts.forEach(p => Array.isArray(p) ? h('b', '', el, p[0]) : el.append(p)); };
    const setText = (sel, t) => document.querySelectorAll(sel).forEach(el => { el.textContent = t; });

    /* popup card, clamped inside its stage; absolutely placed so it never moves the layout */
    function Tip(stage) {
      const el = h('div', 'vz-tip', stage); el.setAttribute('role', 'status');
      return {
        show(build, x, y, pinned) {
          el.replaceChildren(); build(el); el.classList.toggle('pinned', !!pinned); el.classList.add('on');
          const W = stage.clientWidth, w = el.offsetWidth, hh = el.offsetHeight;
          let L = x + 14, T = y - hh - 12;
          if (L + w > W - 6) L = x - w - 14;
          if (L < 6) L = Math.max(6, Math.min(W - w - 6, x - w / 2));
          if (T < 4) T = y + 18;
          el.style.left = L + 'px'; el.style.top = T + 'px';
        },
        hide() { el.classList.remove('on'); }
      };
    }
    const tHead = (el, t) => h('div', 'tip-h', el, t);
    const tTitle = (el, t) => h('div', 'tip-t', el, t);
    const tRow = (el, label, val, color, kind) => { const r = h('div', 'tip-r', el); const i = h('i', kind || '', r); if (color) i.style.setProperty('--sc', color); else i.className = 'none'; h('span', '', r, label); h('b', '', r, val); return r; };
    const tNote = (el, t) => h('div', 'tip-n', el, t);
    const relEl = (stage, node) => { const a = stage.getBoundingClientRect(), b = node.getBoundingClientRect(); return [b.left - a.left + b.width / 2, b.top - a.top]; };

    function seg(name, onPick) {
      const g = document.querySelector(`[data-seg="${name}"]`); if (!g) return { clear() { } };
      g.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
        g.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); onPick(b.dataset.v);
      }));
      return { clear() { g.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', 'false')); } };
    }
    function combo(name, opts) {
      const host = document.querySelector(`[data-cb="${name}"]`); if (!host) return { set() { } };
      h('i', 'bi bi-search', host).setAttribute('aria-hidden', 'true'); const inp = h('input', '', host); h('i', 'bi bi-chevron-down', host).setAttribute('aria-hidden', 'true');
      const ul = h('ul', '', host); ul.hidden = true; ul.setAttribute('role', 'listbox');
      inp.type = 'text'; inp.placeholder = opts.placeholder || 'Type a country'; inp.setAttribute('role', 'combobox'); inp.setAttribute('aria-autocomplete', 'list'); inp.setAttribute('aria-expanded', 'false'); inp.setAttribute('aria-label', opts.label || 'Find a country'); inp.autocomplete = 'off';
      const list = opts.items; let act = 0;
      function draw() {
        const q = inp.value.trim().toLowerCase();
        const shown = list.filter(c => !q || c.n.toLowerCase().includes(q) || c.i.toLowerCase() === q).slice(0, 60);
        ul.replaceChildren();
        if (opts.allowNone) { const li = h('li', '', ul, 'None'); li.dataset.none = '1'; }
        if (!shown.length) h('li', 'none', ul, 'No match');
        shown.forEach(c => { const li = h('li', '', ul, c.n); h('span', '', li, opts.sub ? opts.sub(c) : ''); li.dataset.i = c.i; });
        act = 0; mark();
      }
      const items = () => [...ul.querySelectorAll('li[data-i],li[data-none]')];
      function mark() { items().forEach((li, k) => li.setAttribute('aria-selected', k === act)); const a = items()[act]; if (a) a.scrollIntoView({ block: 'nearest' }); }
      function pick(li) { if (!li) return; if (li.dataset.none) { inp.value = ''; opts.onPick(null); } else { const c = BY[li.dataset.i]; inp.value = c.n; opts.onPick(c); } ul.hidden = true; inp.setAttribute('aria-expanded', 'false'); }
      inp.addEventListener('focus', () => { inp.select(); draw(); ul.hidden = false; inp.setAttribute('aria-expanded', 'true'); });
      inp.addEventListener('input', () => { draw(); ul.hidden = false; });
      inp.addEventListener('keydown', e => {
        const n = items().length;
        if (e.key === 'ArrowDown') { e.preventDefault(); act = Math.min(n - 1, act + 1); mark(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); act = Math.max(0, act - 1); mark(); }
        else if (e.key === 'Enter') { e.preventDefault(); pick(items()[act]); inp.blur(); }
        else if (e.key === 'Escape') { ul.hidden = true; inp.blur(); }
      });
      ul.addEventListener('mousedown', e => { const li = e.target.closest('li[data-i],li[data-none]'); if (li) { e.preventDefault(); pick(li); inp.blur(); } });
      inp.addEventListener('blur', () => setTimeout(() => { ul.hidden = true; inp.setAttribute('aria-expanded', 'false'); }, 120));
      if (opts.value) inp.value = opts.value.n;
      return { set(c) { inp.value = c ? c.n : ''; } };
    }
    function onResize(node, fn) { let w = 0; if (node.clientWidth) { w = node.clientWidth; fn(w); } new ResizeObserver(() => { const nw = node.clientWidth; if (nw && Math.abs(nw - w) > 2) { w = nw; fn(nw); } }).observe(node); }
    function kbd(el) { el.tabIndex = 0; el.addEventListener('focus', () => el.dispatchEvent(new Event('pointerenter'))); el.addEventListener('blur', () => el.dispatchEvent(new Event('pointerleave'))); }
    function row3(host, cls) { const r = h('div', 'r3' + (cls ? ' ' + cls : ''), host); return { r, l: h('div', 'r3-l', r), m: h('div', 'r3-m', r), v: h('div', 'r3-v', r) }; }
    function svgIn(cell, H, fn) { const svg = s('svg', { class: 'ch', height: H, 'aria-hidden': 'true' }, cell); requestAnimationFrame(() => { const W = svg.clientWidth || 400; svg.setAttribute('viewBox', `0 0 ${W} ${H}`); fn(svg, W); }); return svg; }
    const sorted = SC.slice().sort((a, b) => a.n.localeCompare(b.n));
    const stageOf = name => { const host = document.querySelector(`[data-chart="${name}"]`); return host ? [host, host.closest('.vz-stage')] : [null, null]; };

    /* =====================================================================
       1. Scatter: recruitment vs exploitation risk (Rankings, under the table)
       ===================================================================== */
    (function scatter() {
      const [host, stage] = stageOf('scatter'); if (!host) return;
      const tip = Tip(stage);
      let on = new Set(REGK.length ? REGK : [null]), pins = new Set(), hot = null, W = 800, pts = [];
      const regionOf = c => REGK.length ? c.g : null;
      const pctR = pctOf(SC.map(c => c.R)), pctE = pctOf(SC.map(c => c.E));
      const corr = (() => { const xs = SC.map(c => c.R), ys = SC.map(c => c.E), mx = avg(xs), my = avg(ys); let a = 0, b = 0, d = 0; xs.forEach((x, i) => { a += (x - mx) * (ys[i] - my); b += (x - mx) ** 2; d += (ys[i] - my) ** 2; }); return a / Math.sqrt(b * d); })();
      setTake('scatter', [[corr > 0.5 ? 'Mostly, yes.' : 'Only loosely.'], ` Countries that score high on one stage usually score high on the other, so the dots rise together from bottom left to top right (correlation ${corr.toFixed(2)}). The countries that sit away from that rising band are the ones where one stage stands out.`]);
      const box = document.querySelector('[data-cks="scatter"]');
      if (box && REGK.length) {
        REGK.forEach(k => {
          const lab = h('label', 'ck', box), inp = h('input', '', lab); inp.type = 'checkbox'; inp.checked = true; inp.value = k;
          h('span', '', lab, REG[k]); h('span', 'n', lab, String(SC.filter(c => c.g === k).length));
          inp.addEventListener('change', () => { inp.checked ? on.add(k) : on.delete(k); draw(); });
        });
      } else if (box) box.closest('.vz-ctl').hidden = true;
      combo('scatter', { items: sorted, sub: c => 'rank ' + c.k, onPick: c => { if (!c) return; const g = regionOf(c); if (!on.has(g)) { on.add(g); const cb = box && box.querySelector(`input[value="${g}"]`); if (cb) cb.checked = true; } pins.add(c.i); hot = c.i; draw(); } });
      function draw() {
        host.replaceChildren(); pts = [];
        const mob = W < 560, H = mob ? Math.round(W * 1.0) : Math.min(500, Math.round(W * 0.52));
        const m = { l: 46, r: 16, t: 14, b: 42 }, lo = 0, hi = 0.8;
        const x = v => m.l + (v - lo) / (hi - lo) * (W - m.l - m.r), y = v => H - m.b - (v - lo) / (hi - lo) * (H - m.t - m.b);
        const svg = s('svg', { class: 'ch', viewBox: `0 0 ${W} ${H}`, height: H, tabindex: 0, role: 'img', 'aria-label': `Scatter of ${NSC} countries: recruitment risk across, exploitation risk up. Arrow keys step through countries in rank order; Enter keeps one labeled.` }, host);
        const g = s('g', { class: 'g-grid' }, svg);
        [0.2, 0.4, 0.6, 0.8].forEach(v => { s('line', { x1: x(v), x2: x(v), y1: m.t, y2: H - m.b }, g); s('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v) }, g); });
        [0, 0.2, 0.4, 0.6, 0.8].forEach(v => { txt(svg, x(v), H - m.b + 17, v.toFixed(1), 'ax-t', { 'text-anchor': 'middle' }); txt(svg, m.l - 8, y(v) + 4, v.toFixed(1), 'ax-t', { 'text-anchor': 'end' }); });
        s('line', { x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b, class: 'ax-base' }, svg);
        s('line', { x1: m.l, x2: m.l, y1: m.t, y2: H - m.b, class: 'ax-base' }, svg);
        txt(svg, W - m.r, H - 6, 'Recruitment risk, higher →', 'ax-l', { 'text-anchor': 'end' });
        txt(svg, 13, m.t, 'Exploitation risk, higher →', 'ax-l', { transform: `rotate(-90 13 ${m.t})`, 'text-anchor': 'end' });
        const layer = s('g', {}, svg);
        SC.slice().sort((a, b) => a.c - b.c).forEach(c => {
          const px = x(c.R), py = y(c.E), vis = on.has(regionOf(c)), col = TCOL[tierOf(c.c)];
          const e = s('circle', { cx: px, cy: py, r: mob ? 4.5 : 5, class: 'mk sc-pt' + (c.lc ? ' lc' : '') + (vis ? '' : ' ghost') + (pins.has(c.i) ? ' pin' : ''), fill: col, style: `--c:${col}` }, layer);
          if (vis) pts.push({ c, px, py, e });
        });
        if (!pts.length) txt(svg, (m.l + W - m.r) / 2, (m.t + H - m.b) / 2, 'No regions selected', 'zone-l', { 'text-anchor': 'middle' });
        const rings = s('g', {}, svg), lab = s('g', {}, svg);
        const top = pts.slice().sort((a, b) => b.c.c - a.c.c).slice(0, 3).map(p => p.c.i);
        const boxes = [];
        new Set([...pins, ...top]).forEach(i => {
          const p = pts.find(q => q.c.i === i); if (!p) return; const right = p.px < W - 130, wd = p.c.n.length * 6.6 + 4;
          const bx = right ? p.px + 10 : p.px - 10 - wd, by = p.py - 6;
          if (boxes.some(b => bx < b.x + b.w && bx + wd > b.x && by < b.y + 14 && by + 14 > b.y)) return;
          boxes.push({ x: bx, y: by, w: wd });
          txt(lab, p.px + (right ? 10 : -10), p.py + 4, p.c.n, 'dlab' + (pins.has(i) ? '' : ' soft'), { 'text-anchor': right ? 'start' : 'end' });
        });
        pins.forEach(i => { const p = pts.find(q => q.c.i === i); if (p) s('circle', { cx: p.px, cy: p.py, r: 8.5, class: 'pin-ring' }, rings); });
        const hotRing = s('circle', { r: 8, class: 'hot-ring', opacity: 0 }, rings);
        function setHot(p) {
          hot = p ? p.c.i : null; layer.classList.toggle('fade', !!p);
          pts.forEach(q => q.e.classList.toggle('hot', q === p));
          if (p) { hotRing.setAttribute('cx', p.px); hotRing.setAttribute('cy', p.py); hotRing.setAttribute('opacity', 1); showTip(p, svg); }
          else { hotRing.setAttribute('opacity', 0); tip.hide(); }
        }
        const near = (mx, my) => { let b = null, d = 22 * 22; pts.forEach(p => { const dd = (p.px - mx) ** 2 + (p.py - my) ** 2; if (dd < d) { d = dd; b = p; } }); return b; };
        const loc = ev => { const r = svg.getBoundingClientRect(); return [(ev.clientX - r.left) * W / r.width, (ev.clientY - r.top) * H / r.height]; };
        svg.addEventListener('pointermove', ev => setHot(near(...loc(ev))));
        svg.addEventListener('pointerleave', () => setHot(null));
        svg.addEventListener('click', ev => {
          const p = near(...loc(ev)); if (!p) { if (!(ev.metaKey || ev.ctrlKey)) { pins.clear(); draw(); } return; }
          const i = p.c.i; if (ev.metaKey || ev.ctrlKey) { pins.has(i) ? pins.delete(i) : pins.add(i); } else { const only = pins.size === 1 && pins.has(i); pins.clear(); if (!only) pins.add(i); }
          hot = i; draw();
        });
        const order = () => pts.slice().sort((a, b) => a.c.k - b.c.k);
        svg.addEventListener('keydown', ev => {
          const o = order(); if (!o.length) return; const k = o.findIndex(p => p.c.i === hot);
          if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') { ev.preventDefault(); setHot(o[(k + 1) % o.length]); }
          else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') { ev.preventDefault(); setHot(o[k <= 0 ? o.length - 1 : k - 1]); }
          else if (ev.key === 'Enter' && k >= 0) { const i = o[k].c.i; pins.has(i) ? pins.delete(i) : pins.add(i); hot = i; draw(); host.querySelector('svg').focus(); }
          else if (ev.key === 'Escape') setHot(null);
        });
        if (hot) { const p = pts.find(q => q.c.i === hot); if (p) requestAnimationFrame(() => setHot(p)); }
      }
      function showTip(p, svg) {
        const c = p.c, r = svg.getBoundingClientRect(), sr = stage.getBoundingClientRect(), k = r.width / W;
        const pr = pctR(c.R), pe = pctE(c.E);
        tip.show(el => {
          if (REG[c.g]) tHead(el, REG[c.g]); tTitle(el, c.n);
          tRow(el, 'Overall rank', '#' + c.k + ' of ' + NSC, null);
          tRow(el, TIER[tierOf(c.c)], f2(c.c), TCOL[tierOf(c.c)], 'dot');
          tRow(el, 'Recruitment risk', f2(c.R), null);
          tRow(el, 'Exploitation risk', f2(c.E), null);
          tNote(el, `Recruitment risk is higher than in ${pr}% of countries; exploitation risk is higher than in ${pe}%. ` +
            (pe - pr >= 15 ? 'What stands out here is how hard it is to leave exploitative work once in it.' :
              pr - pe >= 15 ? 'What stands out here is how exposed people are to risky recruitment.' :
                'Neither stage stands out more than the other.') +
            (c.lc ? ' Two or more domains have no data, so read this with care.' : ''));
        }, r.left - sr.left + p.px * k, r.top - sr.top + p.py * k, pins.has(c.i));
      }
      onResize(host, w => { W = w; draw(); });
    })();

    /* =====================================================================
       2. What drives one country's score (Profiles, follows the page's country picker)
       ===================================================================== */
    (function profile() {
      const [host, stage] = stageOf('profile'); if (!host) return;
      const tip = Tip(stage);
      // bundle.html parks ids of inactive routes under data-oid; find the picker either way
      const pageSel = document.getElementById('country-pick') || document.querySelector('[data-oid="country-pick"]');
      const fromHash = () => BY[(location.hash || '').replace('#', '').toUpperCase()];
      const top = SC.slice().sort((a, b) => a.k - b.k)[0];
      let cur = fromHash() || top, cmp = null, sort = 'hi';
      const follow = c => { if (c && c !== cur) { cur = c; draw(); } };
      if (pageSel) pageSel.addEventListener('change', () => follow(BY[pageSel.value]));
      window.addEventListener('hashchange', () => follow(fromHash()));
      combo('profile2', { items: sorted, allowNone: true, sub: c => 'rank ' + c.k, label: 'Compare with', placeholder: 'None', onPick: c => { cmp = c; draw(); } });
      seg('profile-sort', v => { sort = v; draw(); });
      const pct = DOM.map((d, k) => pctOf(SC.map(c => c.d[k]).filter(v => v != null)));
      const med = DOM.map((d, k) => median(SC.map(c => c.d[k]).filter(v => v != null)));
      const verdict = p => p >= 60 ? `Higher than ${p}%` : p <= 40 ? `Lower than ${100 - p}%` : 'About typical';
      function draw() {
        host.replaceChildren(); tip.hide();
        if (!cur.s) {
          setTake('profile', [[cur.n], ' is not scored: too few of its domains have data to rank it fairly.']);
          h('p', 'vz-empty', host, `Pick a scored country above to see its domain profile.`);
          return;
        }
        const ranked = DOM.map((d, k) => ({ d, k, v: cur.d[k] })).filter(o => o.d.p !== 'M' && o.v != null).map(o => Object.assign(o, { p: pct[o.k](o.v) })).sort((a, b) => b.p - a.p);
        const [a, b] = ranked;
        if (!a) setTake('profile', [[cur.n], ' has too little domain data to say what drives its score.']);
        else if (a.p < 60) setTake('profile', [[cur.n], ` sits at or below most countries in every domain. Its highest relative reading is ${a.d.l.toLowerCase()}, higher than ${a.p}% of countries.`]);
        else if (!b || b.p < 60) setTake('profile', [[cur.n], `’s score is pushed up most by ${a.d.l.toLowerCase()}, where it is higher than ${a.p}% of countries.`]);
        else setTake('profile', [[cur.n], `’s score is pushed up most by ${a.d.l.toLowerCase()} and ${b.d.l.toLowerCase()}, where it is higher than ${a.p}% and ${b.p}% of countries.`]);
        const hd = h('div', 'pf-head', host); h('span', 'nm', hd, cur.n);
        const t = tierOf(cur.c); h('span', 'chip ' + t, hd, TIER[t]);
        if (cur.lc) h('span', 'chip unc', hd, 'Low confidence');
        const st = h('span', 'st', hd); st.append('Rank '); h('b', '', st, '#' + cur.k); st.append(' of ' + NSC + ', overall score '); h('b', '', st, f2(cur.c));
        if (cmp) { const s2 = h('span', 'st', hd); s2.append('compared with ' + cmp.n + (cmp.s ? ' (rank #' + cmp.k + ')' : '')); }
        ['R', 'E'].forEach(ph => {
          const g = h('div', 'grp', host), gl = h('div', '', g); h('b', '', gl, STAGE[ph][0]); gl.append(' '); h('span', '', gl, STAGE[ph][1]);
          const gr = h('span', '', g); gr.append('stage score '); h('b', '', gr, f2(ph === 'R' ? cur.R : cur.E));
          const rows = DOM.map((d, k) => ({ d, k })).filter(o => o.d.p === ph);
          if (sort === 'hi') rows.sort((x, y) => (cur.d[y.k] ?? -1) - (cur.d[x.k] ?? -1));
          rows.forEach(({ d, k }) => row(d, k));
        });
      }
      function row(d, k) {
        const R = row3(host), v = cur.d[k], q = cur.q[k], cv = cmp ? cmp.d[k] : null;
        R.l.textContent = d.l; R.l.title = d.l;
        if (v == null) h('span', 'na', R.v, 'No data');
        else { h('b', '', R.v, f2(v)); h('small', '', R.v, verdict(pct[k](v))); }
        svgIn(R.m, 26, (svg, W) => {
          const x = t => t * W;
          s('rect', { x: 0, y: 5, width: W, height: 16, rx: 4, class: 'trk' }, svg);
          if (v == null) { for (let i = -16; i < W; i += 7) s('line', { x1: i, y1: 21, x2: i + 16, y2: 5, class: 'hatch-l' }, svg); }
          else if (q === 1) s('rect', { x: 1, y: 6, width: Math.max(4, x(v) - 2), height: 14, rx: 3, fill: 'none', stroke: 'var(--rust)', 'stroke-width': 1.75 }, svg);
          else s('rect', { x: 0, y: 5, width: Math.max(4, x(v)), height: 16, rx: 4, fill: 'var(--rust)' }, svg);
          if (med[k] != null) s('rect', { x: x(med[k]) - 1.5, y: 1, width: 3, height: 24, rx: 1.5, fill: 'var(--ink)' }, svg);
          if (cmp && cv != null) s('circle', { cx: x(cv), cy: 13, r: 5, fill: 'var(--paper)', stroke: 'var(--ui)', 'stroke-width': 2 }, svg);
        });
        R.r.addEventListener('pointerenter', () => {
          const [sx, sy] = relEl(stage, R.m);
          tip.show(el => {
            tHead(el, STAGE[d.p][0]); tTitle(el, d.l); h('div', 'tip-plain', el, plain(d));
            tRow(el, cur.n, f2(v), 'var(--rust)');
            tRow(el, 'Typical country', f2(med[k]), 'var(--ink)');
            if (cmp) tRow(el, cmp.n, f2(cv), 'var(--ui)', 'dot');
            tNote(el, v == null ? 'No data for this domain, so the score leaves it out rather than counting it as zero.' : `${cur.n} scores higher than ${pct[k](v)}% of countries here.` + (q === 1 ? ' Low confidence: the sources for this domain are thin for this country.' : ''));
          }, sx, sy);
        });
        R.r.addEventListener('pointerleave', () => tip.hide());
        kbd(R.r);
      }
      onResize(host, () => draw());
    })();

    /* =====================================================================
       3. How certain is each rank (Rankings, above the table)
       ===================================================================== */
    (function bands() {
      const [host, stage] = stageOf('bands'); if (!host) return;
      const tip = Tip(stage);
      const R = SC.slice().sort((a, b) => a.k - b.k), N = R.length, SPAN = 20;
      const word = c => { const w = c.p95 - c.p5; return w <= 10 ? 'Firm' : w <= 30 ? 'Moderate' : 'Uncertain'; };
      let a = 1, focus = null;
      const midStart = Math.round(N / 2 - SPAN / 2) + 1;
      const jumps = { top: 1, mid: midStart, end: N - SPAN + 1 };
      const sg = seg('bands-jump', v => { a = jumps[v]; focus = null; draw(); });
      combo('bands', { items: sorted, sub: c => 'rank ' + c.k, onPick: c => { if (!c) return; focus = c.i; a = Math.max(1, Math.min(N - SPAN + 1, c.k - Math.floor(SPAN / 2))); sg.clear(); draw(); } });
      const spread = c => c.p95 - c.p5;
      const midMed = median(R.slice(midStart - 1, midStart - 1 + SPAN).map(spread));
      const firm = SC.filter(c => c.ts >= 0.9).length;
      setTake('bands', [['Read the tier, not the exact rank.'], ` ${firm} of ${NSC} countries stay in the same risk tier in at least 9 of 10 re-runs. Exact ranks are firm only at the very top; in the middle of the table a country’s possible ranks span about ${Math.round(midMed)} places, so neighbors there are close to tied.`]);
      if (UNC.iterations) setText('[data-unc-iter]', UNC.iterations.toLocaleString('en-US'));
      if (UNC.median_band_width) setText('[data-unc-median]', String(Math.round(UNC.median_band_width)));
      const iter = (UNC.iterations || 10000).toLocaleString('en-US');
      function draw() {
        host.replaceChildren(); tip.hide();
        const vis = R.slice(a - 1, a - 1 + SPAN);
        const lo = Math.max(1, Math.min(...vis.map(c => c.p5)) - 1), hi = Math.min(N, Math.max(...vis.map(c => c.p95)) + 1);
        const ticks = niceTicks(lo, hi, 5);
        const X = W => r => 6 + (r - lo) / Math.max(1, hi - lo) * (W - 12);
        const hd = h('div', 'r3-hd', host); h('span', '', hd, 'Published rank'); const hm = h('span', '', hd); h('span', '', hd, 'Tier, and how often it holds');
        svgIn(hm, 32, (svg, W) => { const x = X(W); txt(svg, W / 2, 11, `Possible ranks, from the ${iter} re-runs`, 'zone-l', { 'text-anchor': 'middle' }); ticks.forEach(t => txt(svg, x(t), 28, '#' + t, 'ax-t', { 'text-anchor': 'middle' })); });
        const rows = h('div', 'rows', host);
        vis.forEach(c => {
          const Rw = row3(rows, focus === c.i ? 'focus' : '');
          h('span', 'k', Rw.l, '#' + c.k); Rw.l.append(c.n); Rw.l.title = c.n;
          h('b', '', Rw.v, TIER[tierOf(c.c)]); h('small', '', Rw.v, `in ${Math.round(c.ts * 100)}% of runs`);
          const col = TCOL[tierOf(c.c)];
          svgIn(Rw.m, 22, (svg, W) => {
            const x = X(W);
            ticks.forEach(t => s('line', { x1: x(t), x2: x(t), y1: 0, y2: 22, stroke: 'var(--grid)', 'stroke-width': 1 }, svg));
            s('rect', { x: x(c.p5) - 4, y: 6, width: Math.max(8, x(c.p95) - x(c.p5) + 8), height: 10, rx: 5, fill: col }, svg);
            s('circle', { cx: x(c.k), cy: 11, r: 4, fill: 'var(--ink)', stroke: 'var(--paper)', 'stroke-width': 1.5 }, svg);
          });
          Rw.r.addEventListener('pointerenter', () => {
            const [sx, sy] = relEl(stage, Rw.m);
            tip.show(el => {
              tHead(el, TIER[tierOf(c.c)]); tTitle(el, c.n);
              tRow(el, 'Published rank', '#' + c.k, 'var(--ink)', 'dot');
              tRow(el, 'Stays in its tier', Math.round(c.ts * 100) + '% of runs', col);
              tRow(el, 'Could land at', `#${c.p5} to #${c.p95}`, null);
              tNote(el, `In ${Math.round(c.ts * 100)} of 100 re-runs it stayed in the ${TIER[tierOf(c.c)].toLowerCase()}. Its exact rank is ${word(c).toLowerCase()}: in 9 of 10 re-runs it fell within a span of ${c.p95 - c.p5 + 1} places.` + (c.lc ? ' Two or more domains have no data, which widens the span.' : ''));
            }, sx, sy);
          });
          Rw.r.addEventListener('pointerleave', () => tip.hide());
          kbd(Rw.r);
        });
      }
      onResize(host, () => draw());
    })();

    /* =====================================================================
       4. Risk across world regions (Home)
       ===================================================================== */
    (function regions() {
      const [host, stage] = stageOf('regions'); if (!host) return;
      if (!REGK.length) { host.closest('.vz').hidden = true; return; }
      const tip = Tip(stage);
      const groups = REGK.map(k => { const cs = SC.filter(c => c.g === k).sort((a, b) => a.c - b.c); const t = { hi: 0, mid: 0, lo: 0 }; cs.forEach(c => t[tierOf(c.c)]++); return { k, cs, t, med: median(cs.map(c => c.c)) }; }).filter(G => G.cs.length).sort((a, b) => b.med - a.med);
      const g0 = groups[0], gN = groups[groups.length - 1];
      const one = groups.filter(G => Object.values(G.t).filter(Boolean).length < 2).map(G => REG[G.k]);
      setTake('regions', [[REG[g0.k]], ` has the highest typical score (${f2(g0.med)}), with ${g0.t.hi} of its ${g0.cs.length} countries in the higher-risk tier. ${REG[gN.k]} has the lowest (${f2(gN.med)}). ` + (one.length ? `Every region except ${one.join(' and ')} spans more than one tier.` : 'Every region spans more than one tier.')]);
      const lo = 0.06, hi = 0.72, X = W => v => 6 + (v - lo) / (hi - lo) * (W - 12), r = 4.5;
      function draw() {
        host.replaceChildren(); tip.hide();
        const hd = h('div', 'r3-hd', host); h('span', '', hd, 'Region'); const hm = h('span', '', hd); h('span', '', hd, 'Countries per tier');
        svgIn(hm, 18, (svg, W) => { const x = X(W); [[lo, CUT[0], 'Lower tier'], [CUT[0], CUT[1], 'Middle'], [CUT[1], hi, 'Higher-risk tier']].forEach(([a, b, t]) => txt(svg, (x(a) + x(b)) / 2, 13, t, 'zone-l', { 'text-anchor': 'middle' })); });
        const box = h('div', 'rows', host);
        groups.forEach(G => {
          const R = row3(box); R.l.classList.add('r3-wrap'); R.l.append(REG[G.k]); h('small', '', R.l, G.cs.length + ' countries');
          h('b', '', R.v, cnt(G.t.hi) + ' higher-risk'); h('small', '', R.v, `${cnt(G.t.mid)} middle, ${cnt(G.t.lo)} lower`);
          const placed = G.cs.map(c => ({ c, v: c.c, lvl: 0 }));
          const svg = s('svg', { class: 'ch', role: 'img', 'aria-label': `${REG[G.k]}: ${G.cs.length} countries, typical score ${f2(G.med)}` }, R.m);
          requestAnimationFrame(() => {
            const W = svg.clientWidth || 400, x = X(W);
            placed.forEach((q, i) => { const px = x(q.v); let lvl = 0; while (placed.slice(0, i).some(o => Math.abs(o.px - px) < r * 2.1 && o.lvl === lvl)) lvl = lvl <= 0 ? -lvl + 1 : -lvl; q.px = px; q.lvl = lvl; });
            const maxL = Math.max(1, ...placed.map(q => Math.abs(q.lvl))), H = Math.max(30, 2 * maxL * r * 2.05 + 14), mid = H / 2;
            svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('height', H);
            s('rect', { x: x(lo), y: 0, width: x(CUT[0]) - x(lo), height: H, fill: 'var(--well)', rx: 3 }, svg);
            s('rect', { x: x(CUT[1]), y: 0, width: x(hi) - x(CUT[1]), height: H, fill: 'color-mix(in srgb, var(--r2) 20%, var(--paper))', rx: 3 }, svg);
            s('rect', { x: x(G.med) - 1.5, y: 1, width: 3, height: H - 2, rx: 1.5, fill: 'var(--ink)' }, svg);
            const lay = s('g', {}, svg);
            const dots = placed.map(q => ({ q, cy: mid + q.lvl * r * 2.05, e: null }));
            dots.forEach(d => { d.e = s('circle', { cx: d.q.px, cy: d.cy, r, fill: TCOL[tierOf(d.q.c.c)], class: 'mk sc-pt' }, lay); });
            const ring = s('circle', { r: r + 3, class: 'hot-ring', opacity: 0 }, svg);
            svg.addEventListener('pointermove', ev => {
              const b = svg.getBoundingClientRect(), mx = (ev.clientX - b.left) * W / b.width, my = (ev.clientY - b.top) * H / b.height;
              let best = null, bd = 14 * 14; dots.forEach(d => { const dd = (d.q.px - mx) ** 2 + (d.cy - my) ** 2; if (dd < bd) { bd = dd; best = d; } });
              lay.classList.toggle('fade', !!best); dots.forEach(d => d.e.classList.toggle('hot', d === best));
              if (!best) { ring.setAttribute('opacity', 0); tip.hide(); return; }
              ring.setAttribute('cx', best.q.px); ring.setAttribute('cy', best.cy); ring.setAttribute('opacity', 1);
              const sr = stage.getBoundingClientRect(), c = best.q.c, d = c.c - G.med;
              tip.show(el => { tHead(el, REG[G.k]); tTitle(el, c.n); tRow(el, TIER[tierOf(c.c)], f2(c.c), TCOL[tierOf(c.c)], 'dot'); tRow(el, 'Overall rank', '#' + c.k + ' of ' + NSC, null); tNote(el, Math.abs(d) < 0.02 ? 'About the same as the typical country in its region.' : `${d > 0 ? 'Higher' : 'Lower'} than the typical country in its region by ${Math.abs(d).toFixed(2)}.`); }, b.left - sr.left + best.q.px * b.width / W, b.top - sr.top + best.cy * b.height / H);
            });
            svg.addEventListener('pointerleave', () => { lay.classList.remove('fade'); ring.setAttribute('opacity', 0); tip.hide(); });
          });
        });
        const ft = h('div', 'r3-hd', host); h('span', '', ft, ''); const fm = h('span', '', ft); h('span', '', ft, '');
        svgIn(fm, 18, (svg, W) => { const x = X(W); [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7].forEach(t => txt(svg, x(t), 12, t.toFixed(1), 'ax-t', { 'text-anchor': 'middle' })); });
        const lab = h('div', 'r3-hd', host); h('span', '', lab, ''); h('span', '', lab, 'Overall score, higher means more risk').style.textAlign = 'center'; h('span', '', lab, '');
      }
      onResize(host, () => draw());
    })();

    /* =====================================================================
       5. How complete is the data (Limitations); popups show counts only
       ===================================================================== */
    (function coverage() {
      const [host, stage] = stageOf('coverage'); if (!host) return;
      const tip = Tip(stage);
      const QN = ['Full data', 'Low confidence', 'No data'], QC = ['s-full', 's-low', 's-none'];
      const rows = DOM.map((d, k) => { const t = [0, 0, 0]; SC.forEach(c => t[c.q[k]]++); return { d, k, t }; });
      const scored = rows.filter(r => r.d.p !== 'M'), lowMost = scored.filter(r => r.t[1] / NSC >= 0.5).length, gaps = scored.slice().sort((a, b) => b.t[2] - a.t[2]);
      setTake('coverage', [[`${lowMost} of the ${scored.length} scored domains are low confidence for most countries`], `, because their sources are thin everywhere, not in one place. The largest gaps are ${gaps[0].d.l.toLowerCase()} (no data for ${gaps[0].t[2]} countries) and ${gaps[1].d.l.toLowerCase()} (${gaps[1].t[2]}).`]);
      let pick = null;
      combo('coverage', { items: sorted, allowNone: true, placeholder: 'Type a country', sub: c => 'rank ' + c.k, onPick: c => { pick = c; paintPick(); } });
      ['R', 'E', 'M'].forEach(ph => {
        const list = rows.filter(r => r.d.p === ph); if (!list.length) return;
        const g = h('div', 'grp', host), gl = h('div', '', g); h('b', '', gl, STAGE[ph][0]); gl.append(' '); h('span', '', gl, STAGE[ph][1]);
        list.forEach(r => {
          const R = row3(host); R.l.textContent = r.d.l; R.l.title = r.d.l;
          h('b', '', R.v, r.t[2] ? r.t[2] + ' with no data' : 'No gaps'); h('small', '', R.v, r.t[1] ? r.t[1] + ' low confidence' : 'all full data');
          const sb = h('div', 'sb', R.m);
          r.t.forEach((n, qi) => {
            if (!n) return;
            const i = h('i', QC[qi] + (n / NSC < 0.07 ? ' lbl-off' : ''), sb, String(n)); i.style.flex = n + ' 1 0';
            i.setAttribute('aria-label', `${r.d.l}: ${n} countries, ${QN[qi].toLowerCase()}`);
            i.addEventListener('pointerenter', () => { const [sx, sy] = relEl(stage, i); tip.show(el => { tHead(el, r.d.l); tTitle(el, `${n} ${n === 1 ? 'country' : 'countries'}: ${QN[qi].toLowerCase()}`); tNote(el, ['Scored from full source data.', 'Counts toward the score, but its sources are thin, so small differences between countries are not meaningful.', 'Left out of these countries’ scores, never counted as zero.'][qi]); }, sx, sy); });
            i.addEventListener('pointerleave', () => tip.hide());
            kbd(i);
          });
        });
      });
      const out = h('div', 'mo-list', host); out.setAttribute('aria-live', 'polite');
      function paintPick() {
        out.replaceChildren();
        if (!pick) { out.append('Pick a country above to see which of its domains are thin or missing.'); return; }
        const t = [0, 0, 0]; pick.q.forEach(q => t[q]++);
        const p = h('div', '', out); h('b', '', p, pick.n); p.append(`: ${t[0]} of ${DOM.length} domains with full data` + (t[1] ? `, ${t[1]} low confidence` : '') + (t[2] ? `, ${t[2]} with no data` : '') + '.');
        if (t[1] || t[2]) {
          const ch = h('div', 'chips', out);
          DOM.forEach((d, k) => { if (pick.q[k] === 1) h('span', 'chip unc', ch, d.l + ': low confidence'); else if (pick.q[k] === 2) h('span', 'chip lo', ch, d.l + ': no data'); });
        }
      }
      paintPick();
    })();

    /* =====================================================================
       6. Which conditions are getting better or worse (For policymakers)
          bars out of all countries; "no data", never 0; popup counts only; click lists countries
       ===================================================================== */
    (function momentum() {
      const [host, stage] = stageOf('momentum'); if (!host) return;
      if (!FL.trendsOk) { host.textContent = 'Trend data is not available in this build.'; return; }
      const tip = Tip(stage);
      const KS = [['b', 'Improving', 's-up', 'var(--ui)'], ['s', 'Stable', 's-flat', 'color-mix(in srgb, var(--ui-soft) 30%, var(--paper))'], ['w', 'Worsening', 's-down', 'var(--rust)'], ['n', 'No data', 's-none', 'var(--ui-soft)']];
      const rows = DOM.map((d, k) => { const o = { d, k, b: [], s: [], w: [], n: [] }; C.forEach(c => { o[c.t[k]].push(c); }); o.read = o.b.length + o.s.length + o.w.length; return o; });
      const has = rows.filter(r => r.read > 0), none = rows.filter(r => !r.read);
      const best = has.slice().sort((a, b) => b.b.length - a.b.length)[0], worst = has.slice().sort((a, b) => b.w.length - a.w.length)[0];
      setText('[data-n-all]', String(NALL));
      setTake('momentum', [[best.d.l], ` is improving in the most countries (${best.b.length} of the ${best.read} with a trend read). `, [worst.d.l], ` has the most countries worsening (${worst.w.length} of ${worst.read}).`]);
      let picked = null;
      const hd = h('div', 'r3-hd', host); h('span', '', hd, 'Domain'); h('span', '', hd, `All ${NALL} countries`); h('span', '', hd, 'Countries with a trend read');
      const btns = [];
      has.forEach(r => {
        const R = row3(host); R.l.textContent = r.d.l; R.l.title = r.d.l;
        h('b', '', R.v, `${r.read} of ${NALL}`); h('small', '', R.v, r.read === NALL ? 'every country' : `${r.n.length} with no data`);
        const sb = h('div', 'sb', R.m);
        KS.forEach(([key, word, cls]) => {
          const list = r[key]; if (!list.length) return;
          const i = h('i', cls + (list.length / NALL < 0.06 ? ' lbl-off' : ''), sb, key === 'n' && list.length / NALL >= 0.2 ? list.length + ' no data' : String(list.length)); i.style.flex = list.length + ' 1 0';
          i.tabIndex = 0; i.setAttribute('role', 'button'); i.setAttribute('aria-pressed', 'false'); i.setAttribute('aria-label', `${r.d.l}: ${list.length} countries, ${word.toLowerCase()}. Press to list them.`);
          const show = () => { const [sx, sy] = relEl(stage, i); tip.show(el => { tHead(el, r.d.l); tTitle(el, `${list.length} ${list.length === 1 ? 'country' : 'countries'}: ${word.toLowerCase()}`); KS.forEach(([k2, w2, , col]) => tRow(el, w2, cnt(r[k2].length), col)); tNote(el, key === 'n' ? 'No 12-year trend read for these countries in this domain.' : 'Direction over 12 years, not a rate of change.'); }, sx, sy); };
          i.addEventListener('pointerenter', show); i.addEventListener('focus', show);
          i.addEventListener('pointerleave', () => tip.hide()); i.addEventListener('blur', () => tip.hide());
          const act = () => { picked = picked && picked.i === i ? null : { i, r, list, word }; btns.forEach(x => x.setAttribute('aria-pressed', !!picked && x === picked.i)); paint(); };
          i.addEventListener('click', act); i.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
          btns.push(i);
        });
      });
      if (none.length) { const nl = h('p', 'nodata-line', host); h('b', '', nl, 'No trend data yet: '); nl.append(none.map(r => r.d.l).join(', ') + '. The trend analysis has no reads for these domains, so they are left off rather than drawn as empty bars.'); }
      const out = h('div', 'mo-list', host); out.setAttribute('aria-live', 'polite');
      function paint() {
        out.replaceChildren();
        if (!picked) { out.append('Click a colored part of a bar to list the countries it counts.'); return; }
        const p = h('div', '', out); h('b', '', p, `${picked.list.length} countries: ${picked.word.toLowerCase()}`); p.append(` in ${picked.r.d.l.toLowerCase()}`);
        const cs = h('div', 'cs', out); picked.list.slice().sort((a, b) => (a.k || 999) - (b.k || 999) || a.n.localeCompare(b.n)).forEach(c => { const sp = h('span', '', cs, c.n); if (c.k) h('em', '', sp, '#' + c.k); });
      }
      paint();
    })();

    /* ---------- helpers ---------- */
    function avg(a) { return a.reduce((p, q) => p + q, 0) / a.length; }
    function median(a) { const b = a.slice().sort((x, y) => x - y), n = b.length; return n ? (n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2) : null; }
    // percent of the other values strictly below v, as a whole number
    function pctOf(vals) { const b = vals.slice().sort((x, y) => x - y), n = b.length; return v => { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (b[m] < v) lo = m + 1; else hi = m; } return Math.round(100 * lo / Math.max(1, n - 1)); }; }
    function niceTicks(lo, hi, n) { const span = hi - lo, raw = span / n, mag = 10 ** Math.floor(Math.log10(raw)), st = [1, 2, 5, 10].map(x => x * mag).find(x => x >= raw) || mag * 10; const out = []; for (let v = Math.ceil(lo / st) * st; v <= hi; v += st) out.push(Math.max(1, Math.round(v))); return [...new Set(out)]; }
  }
})();

/* Guided tour. Picks 2026.11.26: step overlay (dimmed
   page, one spot lit, a small card with Back, Next and Skip); it opens only from a
   button (the corner "Take the tour" button, or the entry on Home), never by itself.

   The tour never moves the visitor silently. Every page or tab change is its own
   step: the real control (a header menu item, a map layer, the phase switch, the
   country picker) is lit with "Click X", the visitor clicks it (or Next does it for
   them), and the next step says where they are and how they got there.

   Works on the multi-page site and in bundle.html (hash routes). Only the lit spot
   is interactive; the rest of the page is blocked while a step is open. If a step's
   target is not there yet (data still loading), the card shows centered at once and
   moves to the target when it appears. */
(function () {
  "use strict";
  if (window.FLSRITour) return;

  var KEY = "flsri-tour-step";

  /* kinds: "info" lights a part of the page; "nav" lights a header menu item and
     moves to another page; "do" lights an in-page control and waits for it. */
  var STEPS = [
    { page: "index", kind: "info", target: [".home-hero-copy"],
      title: "What the index measures",
      body: "The index scores 184 countries on the structural conditions that enable forced labor. It maps those conditions; it does not count how many people are in forced labor." },
    { page: "index", kind: "nav", nav: ["Explore", "Map", "explore"],
      title: "Click Map to open the map",
      body: "The map sits under Explore in the header. Click Map, or press Next to open it." },
    { page: "explore", kind: "info", rect: exploreRect,
      arrive: "You are on the Map page, opened from Explore › Map in the header.",
      title: "Hover any country",
      body: "Darker means more of the conditions that enable forced labor are present together. Scroll to zoom and drag to move around. Hover a country for its score; clicking one opens its full profile." },
    { page: "explore", kind: "do", avoid: ".mo-layers", act: { sel: '#explore-phase button[data-phase="R"]', on: "click" },
      title: "Click Recruitment to see one phase",
      body: "The phase switch in the layer card shows the composite or either of its two halves. Click Recruitment, or press Next." },
    { page: "explore", kind: "info", avoid: ".mo-layers", target: ["#explore-phase", "#explore-phase-def"],
      arrive: "The map now shows the Recruitment phase.",
      title: "What each phase captures",
      body: "The line under the switch defines the phase on screen, and (i) opens the full definition. Recruitment and Exploitation combine into the composite; Monetization stays outside the score." },
    { page: "explore", kind: "do", avoid: ".mo-layers", act: { sel: '#explore-layers button[data-layer="subnational"]', on: "click" },
      title: "Click Subnational risk surface",
      body: "The layer menu changes what the map shows. Click Subnational risk surface to see the regions a national average conceals, or press Next." },
    { page: "explore", kind: "info", rect: exploreRect,
      arrive: "The map now shows the subnational layer.",
      title: "Regions inside countries",
      body: "About 1,450 admin-1 regions in 79 countries. Some countries with a middling national score contain regions among the highest-risk places in the data." },
    { page: "explore", kind: "nav", nav: ["Explore", "Country profiles", "profiles"],
      title: "Click Country profiles",
      body: "Profiles sit under Explore in the header, next to Map. Click Country profiles, or press Next to open them." },
    { page: "profiles", kind: "info", target: [".cp-body > h3", ".cp-bars"],
      arrive: "You are on Country profiles, opened from Explore › Country profiles in the header.",
      title: "One country, up close",
      body: "Each profile splits the score into vulnerability to recruitment (R) and conditions for unchecked exploitation (E). The published score is the geometric mean of the two." },
    { page: "profiles", kind: "info", target: ["#cp-domain-circles .dom-phase"],
      title: "Domain by domain, with confidence",
      body: "Each circle is one structural domain. Domains that run on thin or partial data are flagged low confidence; domains with no data stay grey rather than counted as zero." },
    { page: "profiles", kind: "do", act: { sel: "#country-pick", on: "change", auto: pickCountry },
      title: "Choose another country",
      body: "The picker above the profile switches countries. Pick any country, or press Next to open Thailand." },
    { page: "profiles", kind: "nav", nav: ["Explore", "Simulation", "simulate"],
      arrive: "The profile now shows the country you chose.",
      title: "Click Simulation",
      body: "The simulator is under Explore in the header too. Click Simulation, or press Next to open it." },
    { page: "simulate", kind: "info", target: [".sim-panel"],
      arrive: "You are on the Simulation page, opened from Explore › Simulation in the header.",
      title: "Try changing the weights",
      body: "Change the weights or one country's domains and watch the ranking move. The defaults are the published model." },
    { page: "simulate", kind: "nav", nav: ["Methodology", "Sources & limitations", "limitations"],
      title: "Click Sources & limitations",
      body: "The method and its limits are under Methodology in the header. Click Sources & limitations, or press Next to open it." },
    { page: "limitations", kind: "info", target: ["main section.hero .wrap"],
      arrive: "You are on Sources & limitations, opened from Methodology › Sources & limitations in the header.",
      title: "What it cannot tell you",
      body: "The limits, stated plainly: how much of the score tracks governance, which countries are left unscored, and why there is no clean benchmark to test against." }
  ];

  var bundle = !!document.querySelector("section.route[data-route]");
  var base = (function () {
    var s = document.currentScript && document.currentScript.getAttribute("src");
    return s ? s.replace(/assets\/tour\.js.*$/, "") : "";
  })();
  var narrowNav = function () { return innerWidth <= 640; };   // styles.css burger breakpoint
  var narrowCard = function () { return innerWidth <= 640; };  // tour.css docked card

  function currentPage() {
    if (bundle) {
      var v = document.querySelector("section.route[data-route]:not([hidden])");
      return v ? v.getAttribute("data-route") : "index";
    }
    var f = (location.pathname.split("/").pop() || "index.html").replace(/\.html$/, "");
    return f || "index";
  }
  function goTo(page) {
    if (bundle) { location.hash = "#" + page; return; }
    location.href = base + (page === "index" ? "index.html" : "pages/" + page + ".html");
  }
  /* the step is stored only right before a page change, and cleared once read,
     so a reload mid-tour never reopens it */
  function store(i, via) {
    try {
      if (i == null) sessionStorage.removeItem(KEY);
      else sessionStorage.setItem(KEY, JSON.stringify({ i: i, via: via || "" }));
    } catch (e) {}
  }
  function takeStored() {
    try {
      var v = sessionStorage.getItem(KEY);
      sessionStorage.removeItem(KEY);
      if (v == null) return null;
      var o = JSON.parse(v);
      return typeof o === "number" ? { i: o, via: "" } : o;
    } catch (e) { return null; }
  }

  /* ---------- geometry ---------- */
  function exploreRect() {
    var m = document.getElementById("explore-map");
    if (!m) return null;
    var r = m.getBoundingClientRect();
    if (r.width < 50 || r.height < 50) return null;
    return { left: r.left + 4, top: r.top + 4, width: r.width - 8, height: r.height - 8 };
  }
  function visible(n) { return n && n.getClientRects().length > 0; }
  function firstVisible(sel) {
    // bundle.html keeps every page in the DOM, hidden ones included
    return Array.prototype.find.call(document.querySelectorAll(sel), visible) || null;
  }
  function navEls(step) {
    var hdr = firstVisible("#site-header") || document.querySelector("#site-header");
    if (!hdr) return null;
    var group = Array.prototype.find.call(hdr.querySelectorAll(".navgroup"), function (g) {
      var b = g.querySelector(".navtop");
      return b && b.textContent.trim().indexOf(step.nav[0]) === 0;
    });
    if (!group) return null;
    var re = new RegExp("(^|[/#])" + step.nav[2] + "(\\.html)?($|[#/?])");
    var link = Array.prototype.find.call(group.querySelectorAll("a.subitem"), function (a) {
      return re.test(a.getAttribute("href") || "");
    });
    return link ? { header: hdr, group: group, top: group.querySelector(".navtop"), link: link } : null;
  }
  function targetEls(step) {
    if (step.kind === "nav") {
      var n = navEls(step);
      if (!n || !visible(n.link)) return [];
      return narrowNav() ? [n.link] : [n.top, n.link];
    }
    if (step.kind === "do") { var c = firstVisible(step.act.sel); return c ? [c] : []; }
    if (!step.target) return [];
    var out = [];
    step.target.forEach(function (sel) { var el = firstVisible(sel); if (el) out.push(el); });
    return out.length === step.target.length ? out : [];
  }
  function unionRect(els) {
    var l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
    els.forEach(function (el) {
      var x = el.getBoundingClientRect();
      l = Math.min(l, x.left); t = Math.min(t, x.top); r = Math.max(r, x.right); b = Math.max(b, x.bottom);
    });
    return { left: l, top: t, width: r - l, height: b - t };
  }
  function stepRect(step) {
    if (step.rect) return step.rect();
    var els = targetEls(step);
    return els.length ? unionRect(els) : null;
  }
  function hasTarget(step) { var r = stepRect(step); return !!(r && r.width >= 4 && r.height >= 4); }
  function pad(r, p) {
    var l = Math.max(6, r.left - p), t = Math.max(6, r.top - p);
    var rr = Math.min(innerWidth - 6, r.left + r.width + p), bb = Math.min(innerHeight - 6, r.top + r.height + p);
    return { left: l, top: t, width: Math.max(0, rr - l), height: Math.max(0, bb - t) };
  }

  /* ---------- header menu: open the group the nav step points at ---------- */
  var openedNav = null;
  function openNav(step) {
    var n = navEls(step);
    if (!n) return;
    var navEl = n.header.querySelector(".nav"), burger = n.header.querySelector(".nav-burger");
    if (narrowNav() && navEl && !navEl.classList.contains("nav-open")) {
      navEl.classList.add("nav-open");
      if (burger) burger.setAttribute("aria-expanded", "true");
      openedNav = openedNav || {};
      openedNav.navEl = navEl; openedNav.burger = burger;
    }
    if (!n.group.classList.contains("open")) {
      n.group.classList.add("open");
      n.top.setAttribute("aria-expanded", "true");
      openedNav = openedNav || {};
      openedNav.group = n.group; openedNav.top = n.top;
    }
  }
  function closeNav() {
    if (!openedNav) return;
    if (openedNav.group) { openedNav.group.classList.remove("open"); openedNav.top.setAttribute("aria-expanded", "false"); }
    if (openedNav.navEl) { openedNav.navEl.classList.remove("nav-open"); if (openedNav.burger) openedNav.burger.setAttribute("aria-expanded", "false"); }
    openedNav = null;
  }

  /* ---------- UI ---------- */
  var dim, hole, blocks, card, opener = null, idx = -1, via = "", raf = 0, pollT = 0;

  function build() {
    dim = document.createElement("div");
    dim.className = "tour-dim";
    hole = document.createElement("div");
    hole.className = "tour-hole";
    dim.appendChild(hole);
    // four clear panels around the lit spot catch clicks, so only the spot is live
    blocks = [0, 1, 2, 3].map(function () {
      var b = document.createElement("div");
      b.className = "tour-block";
      b.setAttribute("aria-hidden", "true");
      dim.appendChild(b);
      return b;
    });
    card = document.createElement("div");
    card.className = "tour-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-labelledby", "tour-title");
    card.setAttribute("aria-describedby", "tour-body");
    card.tabIndex = -1;
    card.innerHTML =
      '<p class="tour-k" id="tour-k"></p><p class="tour-where" id="tour-where"></p>' +
      '<h2 id="tour-title"></h2><p id="tour-body"></p>' +
      '<div class="tour-row"><span class="tour-dots" aria-hidden="true"></span>' +
      '<button type="button" class="tour-skip" data-tour="skip">Skip tour</button>' +
      '<button type="button" class="btn btn-ghost" data-tour="back">Back</button>' +
      '<button type="button" class="btn btn-primary" data-tour="next">Next</button></div>';
    card.querySelector(".tour-dots").innerHTML = STEPS.map(function () { return "<i></i>"; }).join("");
    card.addEventListener("click", function (e) {
      var b = e.target.closest("[data-tour]");
      if (!b) return;
      var a = b.getAttribute("data-tour");
      if (a === "skip") end();
      else if (a === "back") go(idx - 1, "");
      else if (a === "next") next();
    });
    document.body.appendChild(dim);
    document.body.appendChild(card);
  }

  function setBlocks(h) {
    var W = innerWidth, H = innerHeight;
    var boxes = h
      ? [[0, 0, W, h.top], [0, h.top + h.height, W, H - h.top - h.height],
         [0, h.top, h.left, h.height], [h.left + h.width, h.top, W - h.left - h.width, h.height]]
      : [[0, 0, W, H], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    blocks.forEach(function (b, i) {
      var x = boxes[i];
      b.style.left = x[0] + "px"; b.style.top = x[1] + "px";
      b.style.width = Math.max(0, x[2]) + "px"; b.style.height = Math.max(0, x[3]) + "px";
    });
  }

  function place() {
    if (idx < 0 || !card || card.hidden) return;
    var step = STEPS[idx];
    var r = stepRect(step);
    var cw = card.offsetWidth, ch = card.offsetHeight, gap = 18, W = innerWidth, H = innerHeight;
    if (!r || r.width < 4 || r.height < 4) {
      dim.classList.add("no-target");
      hole.style.display = "none";
      setBlocks(null);
      card.classList.add("centered");
      card.style.left = Math.round((W - cw) / 2) + "px"; card.style.top = Math.round((H - ch) / 2) + "px";
      return;
    }
    dim.classList.remove("no-target");
    card.classList.remove("centered");
    hole.style.display = "";
    var h = pad(r, step.kind === "info" ? 6 : 5);
    if (narrowCard()) {
      // the card docks to the bottom: the lit spot ends above its top edge
      var cardTop = card.getBoundingClientRect().top;
      var maxB = cardTop - 10;
      if (h.top + h.height > maxB) h.height = Math.max(24, maxB - h.top);
    }
    hole.style.left = h.left + "px"; hole.style.top = h.top + "px";
    hole.style.width = h.width + "px"; hole.style.height = h.height + "px";
    setBlocks(h);
    if (narrowCard()) return; // CSS docks the card to the bottom
    // keep the card off a whole panel around the spot (the map's layer card), not only the spot
    var av = step.avoid && firstVisible(step.avoid);
    if (av) h = unionRect([hole, av]);
    var x, y, clampY = function (v) { return Math.max(12, Math.min(H - ch - 12, v)); };
    var clampX = function (v) { return Math.max(12, Math.min(W - cw - 12, v)); };
    if (W - (h.left + h.width) >= cw + gap + 12) { x = h.left + h.width + gap; y = clampY(h.top + 20); }
    else if (h.left >= cw + gap + 12) { x = h.left - gap - cw; y = clampY(h.top + 20); }
    else if (H - (h.top + h.height) >= ch + gap + 12) { x = clampX(h.left); y = h.top + h.height + gap; }
    else if (h.top >= ch + gap + 12) { x = clampX(h.left); y = h.top - gap - ch; }
    else { x = clampX(h.left + h.width - cw - 24); y = clampY(h.top + h.height - ch - 24); } // inside the spot, bottom right
    card.style.left = Math.round(x) + "px"; card.style.top = Math.round(y) + "px";
  }
  function schedulePlace() { cancelAnimationFrame(raf); raf = requestAnimationFrame(place); }

  function fill() {
    var s = STEPS[idx];
    card.querySelector("#tour-k").textContent = "Tour · Step " + (idx + 1) + " of " + STEPS.length;
    var where = card.querySelector("#tour-where");
    where.textContent = via;
    where.hidden = !via;
    card.querySelector("#tour-title").textContent = s.title;
    card.querySelector("#tour-body").textContent = s.body;
    card.querySelectorAll(".tour-dots i").forEach(function (d, i) { d.classList.toggle("on", i === idx); d.classList.toggle("done", i < idx); });
    card.querySelector('[data-tour="back"]').hidden = idx === 0;
    card.querySelector('[data-tour="next"]').textContent = idx === STEPS.length - 1 ? "Done" : "Next";
  }

  function bringIntoView(step) {
    if (step.kind === "nav") { window.scrollTo(0, 0); return; }
    if (step.rect) { var m = document.getElementById("explore-map"); if (m && m.getBoundingClientRect().top !== 0) m.scrollIntoView({ block: "end", behavior: "instant" }); window.scrollTo(0, 0); return; }
    var els = targetEls(step);
    if (!els.length) return;
    var r = unionRect(els);
    if (narrowCard()) {
      // the card docks to the bottom, so the lit part goes near the top
      window.scrollBy(0, r.top - 70);
    } else if (r.top < 70 || r.top + Math.min(r.height, innerHeight * 0.6) > innerHeight - 20) {
      els[0].scrollIntoView({ block: r.height > innerHeight * 0.7 ? "start" : "center", behavior: "instant" });
      if (els[0].getBoundingClientRect().top < 70) window.scrollBy(0, -80);
    }
  }

  function show(i, how) {
    idx = i;
    via = how || "";
    var step = STEPS[i];
    closeNav();
    if (!card) build();
    document.documentElement.classList.add("tour-on");
    dim.hidden = false; card.hidden = false;
    fill();
    // the card shows at once; it moves to the target when the target appears
    var t0 = Date.now();
    clearTimeout(pollT);
    place();
    pollT = setTimeout(function poll() {
      if (idx !== i) return;
      // after the click that got here has finished (site.js closes open menus on outside clicks)
      if (step.kind === "nav" && !hasTarget(step)) openNav(step);
      if (hasTarget(step)) { bringIntoView(step); place(); return; }
      place();
      if (Date.now() - t0 < 8000) pollT = setTimeout(poll, 120);
    }, 0);
    // focus moves into the card (the visitor asked for the tour), without a ring on any button
    try { card.focus({ preventScroll: true }); } catch (e) { card.focus(); }
  }

  /* move to step i; a page change only ever happens because the visitor pressed
     Back, or through a nav step's own link (clicked by them, or by Next) */
  function go(i, how) {
    if (i < 0 || i >= STEPS.length) return;
    if (STEPS[i].page === currentPage()) { show(i, how); return; }
    store(i, how);
    idx = i;
    hideUI();
    goTo(STEPS[i].page);
  }

  function next() {
    if (idx >= STEPS.length - 1) { end(); return; }
    var s = STEPS[idx];
    if (s.kind === "nav") {
      var n = navEls(s);
      leaveVia(idx + 1);
      if (n) n.link.click(); else goTo(STEPS[idx + 1].page);
      return;
    }
    if (s.kind === "do") {
      var el = firstVisible(s.act.sel);
      var j = idx;
      if (el) { if (s.act.auto) s.act.auto(el); else el.click(); }
      if (idx === j) setTimeout(function () { if (idx === j) show(j + 1, STEPS[j + 1].arrive || ""); }, 250);
      return;
    }
    go(idx + 1, STEPS[idx + 1].arrive || "");
  }

  // a nav step's link is about to change the page: remember where the tour resumes
  function leaveVia(j) {
    store(j, STEPS[j].arrive || "");
    var k = idx;
    hideUI();
    closeNav();
    idx = j;
    // the multi-page site unloads here; in bundle.html the hashchange resumes the tour
    if (bundle) setTimeout(function () { if (idx === j && card && card.hidden) resume(); }, 400);
    return k;
  }

  function hideUI() {
    clearTimeout(pollT);
    document.documentElement.classList.remove("tour-on");
    if (dim) dim.hidden = true;
    if (card) card.hidden = true;
  }

  function end() {
    idx = -1;
    via = "";
    store(null);
    hideUI();
    closeNav();
    var back = opener && document.contains(opener) && opener.offsetParent ? opener : (launcher.hidden ? null : launcher);
    opener = null;
    if (back) try { back.focus({ preventScroll: true }); } catch (e) { back.focus(); }
  }

  function start(from) {
    opener = from || document.activeElement;
    go(0, "");
  }

  /* profiles: Next picks Thailand (or the Philippines if Thailand is already open) */
  function pickCountry(sel) {
    var want = sel.value === "THA" ? "PHL" : "THA";
    if (!Array.prototype.some.call(sel.options, function (o) { return o.value === want; })) {
      var o = Array.prototype.find.call(sel.options, function (x) { return x.value && x.value !== sel.value; });
      if (!o) return;
      want = o.value;
    }
    sel.value = want;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }

  /* ---------- clicks during a step ---------- */
  document.addEventListener("click", function (e) {
    if (idx < 0 || !card || card.hidden) return;
    var s = STEPS[idx];
    if (card.contains(e.target)) return;
    if (s.kind === "nav") {
      var n = navEls(s);
      if (n && n.link.contains(e.target)) { leaveVia(idx + 1); return; } // let the link do its job
      if (n && n.header.contains(e.target)) { e.preventDefault(); e.stopPropagation(); } // keep the menu open, no other route
      return;
    }
    if (s.kind === "do" && s.act.on === "click") {
      var t = e.target.closest && e.target.closest(s.act.sel);
      if (t) { var j = idx; setTimeout(function () { if (idx === j) show(j + 1, STEPS[j + 1].arrive || ""); }, 250); }
    }
  }, true);
  document.addEventListener("change", function (e) {
    if (idx < 0 || !card || card.hidden) return;
    var s = STEPS[idx];
    if (s.kind === "do" && s.act.on === "change" && e.target.matches && e.target.matches(s.act.sel)) {
      var j = idx;
      setTimeout(function () { if (idx === j) show(j + 1, STEPS[j + 1].arrive || ""); }, 350);
    }
  }, true);

  /* ---------- keyboard: Esc ends, Tab stays inside the card ---------- */
  document.addEventListener("keydown", function (e) {
    if (idx < 0 || !card || card.hidden) return;
    if (e.key === "Escape") { e.preventDefault(); end(); return; }
    if (e.key === "Tab") {
      var f = Array.prototype.filter.call(card.querySelectorAll("button"), function (b) { return !b.hidden; });
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1], a = document.activeElement;
      if (!card.contains(a)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
      else if (e.shiftKey && (a === first || a === card)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); }
    }
  });
  window.addEventListener("resize", schedulePlace);
  window.addEventListener("scroll", schedulePlace, true);

  /* ---------- launchers: corner button on Home only (2026.11.26), plus [data-tour-start] (Home hero) ---------- */
  var launcher = document.createElement("button");
  launcher.type = "button";
  launcher.className = "tour-launch";
  launcher.title = "A short walk through the site";
  launcher.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.25"/><path d="M10.6 5.4 9.1 9.1 5.4 10.6 6.9 6.9z"/></svg><span>Take the tour</span>';
  launcher.addEventListener("click", function () { start(launcher); });
  document.body.appendChild(launcher);
  function syncLauncher() { launcher.hidden = currentPage() !== "index"; }
  syncLauncher();
  if (bundle) window.addEventListener("hashchange", function () { setTimeout(syncLauncher, 70); });
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-tour-start]");
    if (b) { e.preventDefault(); start(b); }
  });

  /* ---------- resume only a tour this visitor is walking (never opens by itself) ---------- */
  function resume() {
    var o = takeStored();
    if (!o) {
      // bundle.html: the visitor left the tour's page some other way; drop the tour quietly
      if (bundle && idx >= 0 && STEPS[idx].page !== currentPage()) { idx = -1; hideUI(); closeNav(); }
      return;
    }
    var i = o.i;
    if (i == null || isNaN(i) || i < 0 || i >= STEPS.length) return;
    if (STEPS[i].page === currentPage()) show(i, o.via);
    else { idx = -1; hideUI(); } // they left the tour's path: drop it quietly
  }
  function firstResume() {
    var nav = performance.getEntriesByType && performance.getEntriesByType("navigation")[0];
    if (nav && (nav.type === "reload" || nav.type === "back_forward")) { store(null); return; }
    resume();
  }
  if (bundle) window.addEventListener("hashchange", function () { setTimeout(resume, 60); });
  if (document.readyState === "complete") setTimeout(firstResume, 60);
  else window.addEventListener("load", function () { setTimeout(firstResume, 60); });

  /* a country click on the map opens its profile: the tour follows and says so */
  function leaving(page, how) {
    if (idx < 0) return false;
    for (var j = idx + 1; j < STEPS.length; j++) {
      if (STEPS[j].page === page && STEPS[j].kind === "info") { store(j, how); hideUI(); return true; }
    }
    return false;
  }

  window.FLSRITour = { start: start, end: end, leaving: leaving, active: function () { return idx >= 0; } };
})();

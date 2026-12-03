/* FLSRI public site — shared client logic (published build; see data/scores.json meta for version)
   Wires the composite map to data/scores.json (v0_4_spu_w05_composite),
   the subnational overlay to data/admin1_risk.topojson (risk surface),
   the rankings table, the divergence cards (data/divergence.json), and the
   R/E reweighting simulator. No data is fabricated here: every value shown is
   read from the data files; missing values render as no-data, never as zero. */

(function () {
  "use strict";

  // ---- shared constants ----
  const RAMP = ["#fff7ec","#fde0c5","#fdbf8f","#f99858","#ef7128","#d24f12","#a8320a","#781d07"];
  const NODATA = "#e2dccf";
  // (2026.11.26, item 26) no-surface state: diagonal hatch under a small paper card, no icons
  const NO_SURFACE = (what, cls) => `<div class="st-box na${cls ? " " + cls : ""}"><div class="st-msg"><b>No ${what === "score" ? "score" : "surface"} for this country</b><span>Not measured, which is not the same as low risk.</span></div></div>`;

  // Composite scores top out near 0.66 (Yemen), not 1.0. Ramp domain is fixed to the
  // theoretical 0..1 scale so the legend reads honestly: real countries never reach the dark end.
  function rampColor(v, vmax) {
    if (v === null || v === undefined) return NODATA;
    const t = Math.max(0, Math.min(1, v / vmax));
    const i = Math.min(RAMP.length - 1, Math.floor(t * RAMP.length));
    return RAMP[i];
  }
  // For relative reads (subnational risk surface, 0..~0.78) the values are stretched across the observed range.
  function rampStretch(v, lo, hi) {
    if (v === null || v === undefined || isNaN(v)) return NODATA;
    const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo || 1)));
    const i = Math.min(RAMP.length - 1, Math.floor(t * RAMP.length));
    return RAMP[i];
  }

  const fmt = (v, d = 2) => (v === null || v === undefined || isNaN(v)) ? "—" : Number(v).toFixed(d);

  // ---- antimeridian repair ----------------------------------------------------
  // Natural Earth / world-atlas geometry clips Russia, Fiji and a handful of Pacific
  // features at the dateline, but stores each as ONE ring whose vertices sit at both
  // -180 and +180. In any cylindrical projection that single ring spans the entire map
  // width, so Leaflet fills a horizontal band straight across the globe (the "streaks").
  // The geometry is repaired up front: every ring is split at each antimeridian crossing
  // into separate east/west pieces, each closed along the ±180 edge, so nothing wraps.
  // Verified against world-atlas@2 countries-50m (Russia 2 rings, Fiji 1 ring) and the
  // admin1 risk surface. Pure data transform — colours/values are untouched.
  function splitRing(ring) {
    if (!ring || ring.length < 2) return [ring];
    const segs = [];
    let cur = [ring[0]];
    for (let i = 1; i < ring.length; i++) {
      const [x0, y0] = ring[i - 1];
      const [x1, y1] = ring[i];
      if (Math.abs(x1 - x0) > 180) {
        // antimeridian crossing — interpolate the latitude at the dateline
        const b0 = x0 > 0 ? 180 : -180;
        const b1 = -b0;
        const x1u = x1 + (x1 < x0 ? 360 : -360);
        const t = (x1u - x0) !== 0 ? (b0 - x0) / (x1u - x0) : 0;
        const ylat = y0 + (y1 - y0) * t;
        cur.push([b0, ylat]);
        segs.push(cur);
        cur = [[b1, ylat], [x1, y1]];
      } else {
        cur.push([x1, y1]);
      }
    }
    segs.push(cur);
    if (segs.length === 1) return [ring];
    // The first and last pieces are one piece: the ring is closed, so it ends where it began, on the
    // same side of the dateline. Closed separately, each got a straight chord across the land
    // (the crossed wedges over Chukotka). Joined, every piece starts and ends on the
    // ±180 edge and closes along it.
    const a = ring[0], z = ring[ring.length - 1];
    if (a[0] === z[0] && a[1] === z[1]) { const last = segs.pop(); segs[0] = last.concat(segs[0].slice(1)); }
    return segs.map(closeRing);
  }
  function closeRing(r) {
    if (r.length < 3) return r;
    const a = r[0], b = r[r.length - 1];
    if (a[0] !== b[0] || a[1] !== b[1]) r.push([a[0], a[1]]);
    return r;
  }
  function ringCrosses(ring) {
    for (let i = 1; i < ring.length; i++) {
      if (Math.abs(ring[i][0] - ring[i - 1][0]) > 180) return true;
    }
    return false;
  }
  // Repair a single Polygon's coordinate array (array of rings) -> array of polygons.
  function splitPolygon(rings) {
    // Only act if the outer ring crosses; otherwise return as-is (one polygon).
    if (!rings.length || !ringCrosses(rings[0])) return [rings];
    // Split outer ring; treat each resulting piece as its own polygon.
    // Holes are rare in crossing features and dropped only if they themselves cross;
    // none do in the shipped geometry, so attach non-crossing holes to every piece.
    const outerPieces = splitRing(rings[0]);
    const holes = rings.slice(1).filter(h => !ringCrosses(h));
    return outerPieces.map(p => [p, ...holes]);
  }
  function splitAntimeridian(geojson) {
    geojson.features.forEach(f => {
      const g = f.geometry;
      if (!g) return;
      if (g.type === "Polygon") {
        const polys = splitPolygon(g.coordinates);
        if (polys.length > 1) { g.type = "MultiPolygon"; g.coordinates = polys; }
      } else if (g.type === "MultiPolygon") {
        const out = [];
        g.coordinates.forEach(poly => { splitPolygon(poly).forEach(p => out.push(p)); });
        g.coordinates = out;
      }
    });
    return geojson;
  }

  // ---- data cache ----
  let _scores = null;
  function loadScores() {
    if (_scores) return Promise.resolve(_scores);
    return fetch(rel("data/scores.json")).then(r => r.json()).then(j => {
      _scores = j;
      // tier cuts ship with the data so the JS and the build can never disagree
      if (j.meta && Array.isArray(j.meta.tier_cuts) && j.meta.tier_cuts.length === 2) {
        TIER_CUT[0] = j.meta.tier_cuts[0]; TIER_CUT[1] = j.meta.tier_cuts[1];
      }
      return j;
    });
  }
  // Per-country per-domain scores (data/domains.json). Loaded lazily by the country
  // profile only; resolves to {} on failure so the profile still renders without it.
  let _domains = null;
  function loadDomains() {
    if (_domains) return Promise.resolve(_domains);
    return fetch(rel("data/domains.json")).then(r => r.json())
      .then(j => { _domains = j; return j; })
      .catch(() => { _domains = {}; return _domains; });
  }
  // resolve data/ paths relative to whether the page is at root or in /pages/
  function rel(p) {
    const inPages = location.pathname.includes("/pages/");
    return (inPages ? "../" : "") + p;
  }

  // ---- header + footer injection (single source of truth) ----
  const NAV = [
    ["Home", "index.html"],
    ["Explore", null, [
      ["Map", "explore.html"],
      ["Rankings", "rankings.html"],
      ["Country profiles", "profiles.html"],
      ["Simulation", "simulate.html"],
      ["Intervention", "intervention.html"],
    ]],
    ["Methodology", null, [
      ["How the index works", "framework.html"],
      ["Methodology & limits", "methodology.html"],
      ["Sources & limitations", "limitations.html"],
      ["Indicators & data sources", "indicators.html"],
    ]],
    ["About", null, [
      ["About FLSRI", "about.html"],
      ["For policymakers", "policymakers.html"],
      ["GitHub \u2197", "https://github.com/aml1045/forced-labor-structural-risk-index"],
    ]],
  ];
  function pageHref(file) {
    const inPages = location.pathname.includes("/pages/");
    if (file === "index.html") return inPages ? "../index.html" : "index.html";
    return inPages ? file : "pages/" + file;
  }
  function injectChrome() {
    const here = location.pathname.split("/").pop() || "index.html";
    const renderItem = (item) => {
      const [label, file, children] = item;
      if (children) {
        const active = children.some(([, f]) => f === here);
        const sub = children.map(([l, f]) => {
          if (/^https?:/.test(f)) return `<a class="subitem" href="${f}" target="_blank" rel="noopener">${l}</a>`;
          const cur = (f === here) ? ' aria-current="page"' : "";
          return `<a class="subitem" href="${pageHref(f)}"${cur}>${l}</a>`;
        }).join("");
        return `<div class="navgroup${active ? " active" : ""}"><button type="button" class="navlink navtop" aria-haspopup="true" aria-expanded="false">${label} <i class="bi bi-chevron-down caret" aria-hidden="true"></i></button><div class="submenu">${sub}</div></div>`;
      }
      const cur = (file === here) ? ' aria-current="page"' : "";
      return `<a class="navlink" href="${pageHref(file)}"${cur}>${label}</a>`;
    };
    const links = NAV.map(renderItem).join("");
    const header = document.querySelector("#site-header");
    if (header) {
      header.innerHTML =
        `<a class="skip-link" href="#main">Skip to content</a>` +
        `<div class="nav"><a class="brand" href="${pageHref("index.html")}">FLSRI<small>Forced Labor Structural Risk Index</small></a>` +
        `<button type="button" class="nav-burger" aria-label="Menu" aria-expanded="false" aria-controls="nav-links"></button>` +
        `<div class="navlinks" id="nav-links">${links}</div></div>`;
      // give the main landmark a stable id so the skip link (and screen-reader users) can reach it
      const mainEl = document.querySelector("main");
      if (mainEl && !mainEl.id) mainEl.id = "main";
      // mobile disclosure menu: the burger toggles the whole link list; below the
      // nav breakpoint the submenus render as static accordions (see styles.css)
      const navEl = header.querySelector(".nav");
      const burger = header.querySelector(".nav-burger");
      if (burger && navEl) {
        burger.addEventListener("click", () => {
          const open = navEl.classList.toggle("nav-open");
          burger.setAttribute("aria-expanded", open ? "true" : "false");
        });
      }
      header.querySelectorAll(".navtop").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          const g = btn.closest(".navgroup");
          const open = g.classList.toggle("open");
          btn.setAttribute("aria-expanded", open ? "true" : "false");
        });
      });
      document.addEventListener("click", (e) => {
        if (!e.target.closest(".navgroup")) {
          header.querySelectorAll(".navgroup.open").forEach((g) => {
            g.classList.remove("open");
            const b = g.querySelector(".navtop");
            if (b) b.setAttribute("aria-expanded", "false");
          });
        }
      });
    }
    const footer = document.querySelector("#site-footer");
    if (footer) footer.innerHTML = `<div class="wrap-wide"><div class="footer-grid">
      <div><p class="footer-note">The Forced Labor Structural Risk Index measures the structural conditions associated with forced labor, not its prevalence. It is a tool for identifying where risk is concentrated and why: read alongside, not in place of, on-the-ground knowledge.</p>
      <p class="footer-note">Country geometry &copy; <a href="https://github.com/topojson/world-atlas">world-atlas</a> / Natural Earth (public domain). Sub-national risk surface derived from IPUMS-International census microdata and GDIS disaster locations. Composite scores read directly from the published build output (<code>data/scores.json</code>).</p></div>
      <div><p><strong>Forced Labor Structural Risk Index</strong></p>
      <p class="footer-note" id="footer-version">195 countries in scope, 184 scored. June 2026</p>
      <p class="footer-repo"><a href="https://github.com/aml1045/forced-labor-structural-risk-index" target="_blank" rel="noopener"><i class="bi bi-github" aria-hidden="true"></i>Code and data on GitHub</a></p>
      </div>
    </div></div>`;
    setupGloss();
  }

  // ---- glossary popovers ----
  // Click any element carrying data-gloss="<key>" for a short definition, its theoretical
  // foundation, and the data source behind it. Wired to the per-domain circles and phase
  // headings (profiles) and to domain/concept terms on the framework page; reusable anywhere
  // by adding the attribute. Keys match the domain slugs in data/domains.json.
  const GLOSSARY = {
    "economic-precarity": { kind: "Recruitment domain", label: "Economic precarity",
      def: "Poverty, informality, and income insecurity that push people to accept dangerous or coercive work.",
      basis: "Material vulnerability is the supply-side condition for exploitative recruitment: the exposed, &ldquo;suitable target&rdquo; in a routine-activity reading of harm.",
      src: "World Bank WDI (poverty, inequality, labor productivity); ILOSTAT informal employment." },
    "debt-financialized-dependency": { kind: "Recruitment domain", label: "Debt &amp; financialized dependency",
      def: "Recruitment-fee and migration debt, and the financial dependence that turns a job into bondage.",
      basis: "Operationalizes debt bondage, a named form of forced labour under ILO Convention No.&nbsp;29.",
      src: "World Bank Global Findex (borrowing, informal credit, account exclusion)." },
    "constrained-mobility": { kind: "Recruitment domain", label: "Constrained mobility",
      def: "Restrictions (including sponsorship regimes) that tie a worker&rsquo;s legal status or movement to an employer.",
      basis: "Captures the kafala / sponsorship mechanism through which exit is legally foreclosed.",
      src: "Henley Passport Index; V-Dem freedom of movement; WB Women, Business &amp; the Law (mobility); UNHCR." },
    "ascriptive-exclusion": { kind: "Recruitment domain", label: "Ascriptive exclusion",
      def: "Exclusion by caste, ethnicity, or minority status that channels groups into exploitable work.",
      basis: "Grounds risk in ascriptive (birth-assigned) discrimination as a structural driver of forced labour.",
      src: "ETH-Zurich Ethnic Power Relations, excluded-population share." },
    "gender-structuring": { kind: "Recruitment domain", label: "Gendered labor",
      def: "Gendered segmentation of labor that concentrates risk in feminized and hidden sectors.",
      basis: "Reflects the feminization of precarious, unprotected, and under-counted work.",
      src: "UNDP Gender Inequality Index; World Bank gender LFP gap; ILOSTAT sex-by-sector employment." },
    "age-childhood-structuring": { kind: "Recruitment domain", label: "Age &amp; childhood structuring",
      def: "The presence of child labor and the structures that route minors into work.",
      basis: "Anchored in child labour: the forced-labour-proximate signal least entangled with governance, and the one used to prove incremental validity.",
      src: "World Bank WDI mirroring the ILO&ndash;UNICEF SDG series (child labour, child marriage, out-of-school)." },
    "legal-non-recognition": { kind: "Recruitment domain", label: "Legal non-recognition",
      def: "Statelessness and absent legal status that strip workers of protection and recourse.",
      basis: "Legal personhood is a precondition for labor protection; its absence removes any avenue of recourse.",
      src: "UNHCR statelessness; World Bank birth-registration completeness (SDG&nbsp;16.9.1)." },
    "structural-disruption": { kind: "Recruitment domain", label: "Structural disruption",
      def: "Conflict, displacement, and disaster shocks that abruptly enlarge the vulnerable population.",
      basis: "Acute crises push people into exploitation-exposed conditions faster than protections can adapt.",
      src: "UCDP conflict events; EM-DAT disasters; ND-GAIN climate vulnerability; UNHCR displacement." },
    "economic-structure-demand": { kind: "Exploitation domain", label: "Economic structure &amp; demand",
      def: "The sectoral demand for cheap, coercible labor, the strongest-sourced exploitation domain.",
      basis: "Demand-side reading: certain sectors (agriculture, informal work) structurally pull for unfree labor.",
      src: "World Bank WDI agrarian / sector employment; ILOSTAT informal employment; UNCTAD export concentration." },
    "foreclosed-exit-structural": { kind: "Exploitation domain", label: "Foreclosed exit (structural)",
      def: "Monopsony and exit-cost structures that make leaving a job impossible.",
      basis: "Labor-monopsony and freedom-of-association theory. Flagged low-confidence: its core generating signal is unsourceable at country scale and is carried by proxies.",
      src: "ILOSTAT collective-bargaining coverage, union density, and labour-inspection capacity (proxy stand-ins)." },
    "state-production-of-unfreedom": { kind: "Exploitation domain", label: "State production of unfreedom",
      def: "State-imposed and state-tolerated coercion.",
      basis: "Captures state-imposed forced labour, a distinct ILO category (e.g. compulsory or prison labour).",
      src: "V-Dem forced-labor indicator (v2xcl_slave); shared governance backbone." },
    "domain-a-transnational-concealment": { kind: "Monetization lens", label: "Transnational concealment",
      def: "Cross-border financial machinery that lets the proceeds of exploitation be hidden.",
      basis: "A Disruptor, not a driver: where proceeds are concealed marks a point of intervention, not where risk is worst, so it is held out of the headline score.",
      src: "Basel AML Index; Tax Justice Network Financial Secrecy Index; FATF mutual evaluations." },
    "domain-b-cash-informal-retention": { kind: "Monetization lens", label: "Cash &amp; informal retention",
      def: "Cash-reliant and informal economies in which proceeds are retained outside the formal system.",
      basis: "Disruptor lens on financial opacity; it scores high for wealthy economies too, so it is kept out of the risk composite.",
      src: "World Bank Informal Economy Database; Global Findex financial exclusion." },
    "phase-R": { kind: "Phase (averages into the score)", label: "Recruitment (R)",
      def: "Vulnerability to recruitment: who is exposed, and why. The equal-weight average of the eight Recruitment domains.",
      basis: "One half of the structural claim (an exposed, suitable population) combined with E by geometric mean.",
      src: "Computed from the Recruitment domains." },
    "phase-E": { kind: "Phase (averages into the score)", label: "Exploitation (E)",
      def: "Conditions for unchecked exploitation: whether exploiting that population can run without consequence. The average of the three Exploitation domains.",
      basis: "The other half of the claim (the absence of a capable guardian) combined with R by geometric mean.",
      src: "Computed from the Exploitation domains." },
    "monetization-lens": { kind: "Disruptor lens", label: "Monetization",
      def: "How the proceeds of exploitation are concealed and retained: financial opacity and cash dependence.",
      basis: "Mapped as a point of intervention (where the cycle could be broken), not a driver of risk, so it is deliberately excluded from the published composite.",
      src: "Basel AML Index; Tax Justice Network FSI; World Bank Informal Economy Database; Global Findex." },
    "composite": { kind: "How the score is built", label: "Composite score",
      def: "The published 0&ndash;1 structural-risk score: the geometric mean of the Recruitment (R) and Exploitation (E) phases.",
      basis: "A geometric mean penalizes imbalance: a country scores high only when both an exposed population and an unchecked environment are present; neither half alone produces forced labor.",
      src: "Computed from R and E." },
    "governance-modulator": { kind: "How the score is built", label: "Governance modulation",
      def: "Governance enters once, as a protective modulator: strong rule of law attenuates a domain&rsquo;s risk, weak rule of law leaves it largely intact.",
      basis: "Weak governance is a well-established structural driver of forced labour; rule of law explains roughly two-thirds of the score, disclosed as a finding rather than engineered away.",
      src: "World Bank WGI rule of law; V-Dem rule of law (v2x_rule)." },
  };
  // Foundational academic / legal literature (2026.11.26 refinements, item 19): one short form
  // for every citation, "Author (Year). Title. Venue vol(issue)." with a link only where it was
  // checked: DOIs resolve at doi.org (HTTP 302), official pages answer 200. No link = none verified.
  // ty: article | book | law | report (sets the type icon). Book DOIs for Longva, Tilly and
  // Manning point to the publisher's digital reissue of the same text.
  const DOI = (d) => "https://doi.org/" + d;
  const NORMLEX = (c) => "https://normlex.ilo.org/dyn/nrmlx_en/f?p=NORMLEXPUB:12100:0::NO::P12100_ILO_CODE:" + c;
  const LIT = {
    bales99:    { ty: "book",    a: "Bales", y: 1999, t: "Disposable People: New Slavery in the Global Economy", v: "University of California Press" },
    basuvan98:  { ty: "article", a: "Basu &amp; Van", y: 1998, t: "The Economics of Child Labor", v: "American Economic Review", n: "88(3)" },
    c029:       { ty: "law",     a: "ILO", y: 1930, t: "Forced Labour Convention (No. 29)", href: NORMLEX("C029") },
    genicot02:  { ty: "article", a: "Genicot", y: 2002, t: "Bonded Labor and Serfdom: A Paradox of Voluntary Choice", v: "Journal of Development Economics", n: "67(1)", href: DOI("10.1016/S0304-3878(01)00179-1") },
    longva97:   { ty: "book",    a: "Longva", y: 1997, t: "Walls Built on Sand: Migration, Exclusion, and Society in Kuwait", v: "Westview Press", href: DOI("10.4324/9780429503177") },
    gardner10:  { ty: "book",    a: "Gardner", y: 2010, t: "City of Strangers: Gulf Migration and the Indian Community in Bahrain", v: "Cornell University Press", href: DOI("10.26530/oapen_627411") },
    tilly98:    { ty: "book",    a: "Tilly", y: 1998, t: "Durable Inequality", v: "University of California Press", href: DOI("10.1525/9780520924222") },
    ilo07:      { ty: "report",  a: "ILO", y: 2007, t: "Equality at Work", v: "International Labour Office, Geneva" },
    elson81:    { ty: "article", a: "Elson &amp; Pearson", y: 1981, t: "Nimble Fingers Make Cheap Workers", v: "Feminist Review", n: "7", href: DOI("10.1057/fr.1981.6") },
    standing99: { ty: "article", a: "Standing", y: 1999, t: "Global Feminization Through Flexible Labor", v: "World Development", n: "27(3)", href: DOI("10.1016/S0305-750X(98)00151-X") },
    c182:       { ty: "law",     a: "ILO", y: 1999, t: "Worst Forms of Child Labour Convention (No. 182)", href: NORMLEX("C182") },
    arendt51:   { ty: "book",    a: "Arendt", y: 1951, t: "The Origins of Totalitarianism" },
    stateless54:{ ty: "law",     a: "United Nations", y: 1954, t: "Convention relating to the Status of Stateless Persons", href: "https://treaties.un.org/Pages/ViewDetailsII.aspx?src=TREATY&mtdsg_no=V-3&chapter=5" },
    shelley10:  { ty: "book",    a: "Shelley", y: 2010, t: "Human Trafficking: A Global Perspective", v: "Cambridge University Press", href: DOI("10.1017/CBO9780511760433") },
    gems17:     { ty: "report",  a: "ILO, Walk Free &amp; IOM", y: 2017, t: "Global Estimates of Modern Slavery: Forced Labour and Forced Marriage", v: "International Labour Office, Geneva", href: "https://www.ilo.org/publications/global-estimates-modern-slavery-forced-labour-and-forced-marriage" },
    lebaron19:  { ty: "article", a: "LeBaron &amp; Phillips", y: 2019, t: "States and the Political Economy of Unfree Labour", v: "New Political Economy", n: "24(1)", href: DOI("10.1080/13563467.2017.1420642") },
    phillips15: { ty: "article", a: "Phillips &amp; Mieres", y: 2015, t: "The Governance of Forced Labour in the Global Economy", v: "Globalizations", n: "12(2)", href: DOI("10.1080/14747731.2014.932507") },
    manning03:  { ty: "book",    a: "Manning", y: 2003, t: "Monopsony in Motion: Imperfect Competition in Labor Markets", v: "Princeton University Press", href: DOI("10.1515/9781400850679") },
    c087:       { ty: "law",     a: "ILO", y: 1948, t: "Freedom of Association and Protection of the Right to Organise Convention (No. 87)", href: NORMLEX("C087") },
    untoc00:    { ty: "law",     a: "United Nations", y: 2000, t: "Convention against Transnational Organized Crime (Palermo)", href: "https://www.unodc.org/unodc/en/organized-crime/intro/UNTOC.html" },
    sharman11:  { ty: "book",    a: "Sharman", y: 2011, t: "The Money Laundry: Regulating Criminal Finance in the Global Economy", v: "Cornell University Press", href: DOI("10.7591/cornell/9780801450181.001.0001") },
    schneider00:{ ty: "article", a: "Schneider &amp; Enste", y: 2000, t: "Shadow Economies: Size, Causes, and Consequences", v: "Journal of Economic Literature", n: "38(1)", href: DOI("10.1257/jel.38.1.77") },
    fatf15:     { ty: "report",  a: "FATF", y: 2015, t: "Money Laundering Through the Physical Transportation of Cash", v: "FATF, Paris" },
    cohen79:    { ty: "article", a: "Cohen &amp; Felson", y: 1979, t: "Social Change and Crime Rate Trends: A Routine Activity Approach", v: "American Sociological Review", n: "44(4)", href: DOI("10.2307/2094589") },
    fatf11:     { ty: "report",  a: "FATF", y: 2011, t: "Money Laundering Risks Arising from Trafficking in Human Beings", v: "FATF, Paris" },
    oecd08:     { ty: "report",  a: "OECD &amp; EC-JRC", y: 2008, t: "Handbook on Constructing Composite Indicators: Methodology and User Guide", v: "OECD Publishing", href: DOI("10.1787/9789264043466-en") },
    hdr10:      { ty: "report",  a: "UNDP", y: 2010, t: "Human Development Report 2010", v: "United Nations Development Programme", href: "https://hdr.undp.org/content/human-development-report-2010" },
    datta14:    { ty: "article", a: "Datta &amp; Bales", y: 2014, t: "Slavery in Europe: Part 2, Testing a Predictive Model", v: "Human Rights Quarterly", n: "36(2)", href: DOI("10.1353/hrq.2014.0025") },
    ilo14:      { ty: "report",  a: "ILO", y: 2014, t: "Profits and Poverty: The Economics of Forced Labour", v: "International Labour Office, Geneva", href: "https://www.ilo.org/publications/profits-and-poverty-economics-forced-labour" },
  };
  const LIT_ICON = { article: "bi-journal-text", book: "bi-book", law: "bi-bank", report: "bi-file-earmark-text" };
  // the short form itself (no icon): books and reports italicise the title, articles the journal
  function litText(r) {
    const italTitle = r.ty === "book" || r.ty === "report";
    const title = italTitle ? `<i>${r.t}</i>` : r.t;
    const venue = r.v ? (r.ty === "article" ? ` <i>${r.v}</i>${r.n ? " " + r.n : ""}.` : ` ${r.v}.`) : "";
    const link = r.href ? ` <a class="ref-a" href="${r.href}" target="_blank" rel="noopener" aria-label="Open source (new tab)">${/doi\.org/.test(r.href) ? "DOI" : "Source"}<i class="bi bi-box-arrow-up-right" aria-hidden="true"></i></a>` : "";
    return `<b>${r.a} (${r.y})</b>. ${title}.${venue}${link}`;
  }
  function litRef(id) {
    const r = LIT[id]; if (!r) return "";
    return `<span class="ref1"><i class="bi ${LIT_ICON[r.ty]}" title="${r.ty}" aria-hidden="true"></i><span>${litText(r)}</span></span>`;
  }
  const GLOSS_LIT = {
    "economic-precarity": ["bales99", "basuvan98"],
    "debt-financialized-dependency": ["c029", "genicot02"],
    "constrained-mobility": ["longva97", "gardner10"],
    "ascriptive-exclusion": ["tilly98", "ilo07"],
    "gender-structuring": ["elson81", "standing99"],
    "age-childhood-structuring": ["basuvan98", "c182"],
    "legal-non-recognition": ["arendt51", "stateless54"],
    "structural-disruption": ["shelley10", "gems17"],
    "economic-structure-demand": ["lebaron19", "phillips15"],
    "foreclosed-exit-structural": ["manning03", "c087"],
    "state-production-of-unfreedom": ["c029", "gems17"],
    "domain-a-transnational-concealment": ["untoc00", "sharman11"],
    "domain-b-cash-informal-retention": ["schneider00", "fatf15"],
    "phase-R": ["cohen79"],
    "phase-E": ["cohen79"],
    "monetization-lens": ["fatf11", "shelley10"],
    "composite": ["oecd08", "hdr10"],
    "governance-modulator": ["datta14", "ilo14"],
  };
  // Datasets behind the indicators (item 21 + the Limitations sources tray, item 20). Matched
  // against each signal's `source` text; a home link only where the page answered 200.
  const DATASETS = [
    { k: "wdi",     m: /World Bank WDI|World Bank \(Gender Statistics/, org: "World Bank", name: "World Development Indicators", href: "https://databank.worldbank.org/source/world-development-indicators" },
    { k: "wgi",     m: /WGI/, org: "World Bank", name: "Worldwide Governance Indicators", href: "https://www.worldbank.org/en/publication/worldwide-governance-indicators" },
    { k: "findex",  m: /Findex/, org: "World Bank", name: "Global Findex Database 2025", href: "https://www.worldbank.org/en/publication/globalfindex" },
    { k: "infecdb", m: /Informal Economy Database/, org: "World Bank", name: "Informal Economy Database", href: "https://www.worldbank.org/en/research/brief/informal-economy-database" },
    { k: "ilostat", m: /ILOSTAT/, org: "ILO", name: "ILOSTAT labour statistics", href: "https://ilostat.ilo.org/" },
    { k: "unhcr",   m: /UNHCR/, org: "UNHCR", name: "Refugee Population Statistics" },
    { k: "vdem",    m: /V-Dem/, org: "V-Dem Institute", name: "Varieties of Democracy, Country-Year Core v16", href: "https://v-dem.net/" },
    { k: "demscore",m: /DEMSCORE/, org: "DEMSCORE", name: "legal-status coding", href: "https://www.demscore.se/" },
    { k: "basel",   m: /Basel AML/, org: "Basel Institute on Governance", name: "Basel AML Index 2026", href: "https://index.baselgovernance.org/" },
    { k: "fsi",     m: /Financial Secrecy Index/, org: "Tax Justice Network", name: "Financial Secrecy Index 2025", href: "https://fsi.taxjustice.net/" },
    { k: "henley",  m: /Henley/, org: "Henley &amp; Partners", name: "Henley Passport Index", href: "https://www.henleyglobal.com/passport-index" },
    { k: "epr",     m: /Ethnic Power Relations/, org: "ETH Zurich", name: "Ethnic Power Relations Core 2023", href: "https://icr.ethz.ch/data/epr/" },
    { k: "gii",     m: /Gender Inequality Index/, org: "UNDP", name: "Gender Inequality Index", href: "https://hdr.undp.org/data-center/thematic-composite-indices/gender-inequality-index" },
    { k: "emdat",   m: /EM-DAT/, org: "CRED / UCLouvain", name: "EM-DAT International Disaster Database", href: "https://www.emdat.be/" },
    { k: "ndgain",  m: /ND-GAIN/, org: "Notre Dame", name: "ND-GAIN Country Index 2026", href: "https://gain.nd.edu/our-work/country-index/" },
    { k: "ucdp",    m: /UCDP/, org: "Uppsala Conflict Data Program", name: "Georeferenced Event Dataset v24.1", href: "https://ucdp.uu.se/" },
    { k: "unctad",  m: /unctad/i, org: "UNCTAD", name: "UNCTADstat", href: "https://unctadstat.unctad.org/" },
    { k: "trace",   m: /TRACE/, org: "TRACE International", name: "Bribery Risk Matrix 2024" },
    { k: "glotip",  m: /GLOTiP/, org: "UNODC", name: "Global Report on Trafficking in Persons data", href: "https://www.unodc.org/unodc/en/data-and-analysis/glotip.html" },
  ];
  const datasetOf = (src) => DATASETS.find(d => d.m.test(src || "")) || null;
  let _glossEl = null;
  function closeGloss() { if (_glossEl) { _glossEl.remove(); _glossEl = null; } }
  function openGloss(key, anchor) {
    const g = GLOSSARY[key];
    if (!g || !anchor) return;
    closeGloss();
    const el = document.createElement("div");
    el.className = "gloss-pop";
    el.setAttribute("role", "dialog");
    el.innerHTML =
      `<button class="gloss-x" type="button" aria-label="Close">&times;</button>` +
      `<p class="gloss-kind">${g.kind}</p>` +
      `<h4 class="gloss-term">${g.label}</h4>` +
      `<p class="gloss-def">${g.def}</p>` +
      (g.basis ? `<p class="gloss-row"><span class="gloss-lab">Foundation</span>${g.basis}</p>` : "") +
      (g.src ? `<p class="gloss-row"><span class="gloss-lab">Source</span>${g.src}</p>` : "") +
      ((GLOSS_LIT[key] && GLOSS_LIT[key].length)
        ? `<p class="gloss-row"><span class="gloss-lab">Key literature</span>${GLOSS_LIT[key].map(litRef).join("")}</p>`
        : "");
    document.body.appendChild(el);
    _glossEl = el;
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight, m = 8;
    let left = Math.max(m, Math.min(r.left, window.innerWidth - w - m));
    let top = r.bottom + 6;
    if (top + h + m > window.innerHeight) top = r.top - h - 6;   // flip above the anchor
    top = Math.max(m, Math.min(top, window.innerHeight - h - m)); // always within the viewport
    el.style.left = left + "px";
    el.style.top = top + "px";
    el.querySelector(".gloss-x").addEventListener("click", closeGloss);
  }
  let _glossWired = false;
  function setupGloss() {
    if (_glossWired) return;
    _glossWired = true;
    // make every static [data-gloss] term keyboard-focusable (the framework inline links were
    // mouse-only); dynamically-rendered terms set tabindex/role in their own markup.
    document.querySelectorAll("[data-gloss]").forEach(el => {
      if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");
      if (!el.hasAttribute("role")) el.setAttribute("role", "button");
    });
    document.addEventListener("click", (e) => {
      const t = e.target.closest("[data-gloss]");
      if (t) { e.preventDefault(); openGloss(t.getAttribute("data-gloss"), t); return; }
      if (_glossEl && !e.target.closest(".gloss-pop")) closeGloss();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { closeGloss(); return; }
      const a = document.activeElement;
      if ((e.key === "Enter" || e.key === " ") && a && a.matches && a.matches("[data-gloss]")) {
        e.preventDefault();
        openGloss(a.getAttribute("data-gloss"), a);
      }
    });
    window.addEventListener("resize", closeGloss);
    window.addEventListener("scroll", closeGloss, true);
  }

  // ---- Leaflet helpers ----
  function makeTip(container) {
    const tip = document.createElement("div");
    tip.className = "map-tip";
    container.appendChild(tip);
    return {
      show(html, x, y) { tip.innerHTML = html; tip.style.opacity = "1"; this.move(x, y); },
      move(x, y) {
        const r = container.getBoundingClientRect();
        const w = tip.offsetWidth;
        let lx = x - r.left + 14, ly = y - r.top + 14;
        if (lx + w > r.width - 4) lx = x - r.left - 14 - w;          // flip left of the cursor
        lx = Math.max(4, Math.min(lx, r.width - w - 4));              // narrow maps: keep it inside
        tip.style.left = lx + "px"; tip.style.top = ly + "px";
      },
      hide() { tip.style.opacity = "0"; },
    };
  }

  // Auto-pan options for the explore map's popups. Only a card that would spill past the map's own
  // edge pans the map (by the 16px inset). Overlay cards (layer switch, legend, count) no longer pan
  // the map: keepPopupInside() slides the popup clear of them instead, so a click never moves the
  // world under the reader (before, the 470px/230px paddings asked for pans that the
  // locked bounds refused at low zoom, and the popup landed under the layer card).
  function popupPan(map) {
    return {
      autoPanPaddingTopLeft: [16, 16],
      autoPanPaddingBottomRight: [16, 16],
      // keepInView re-pans on every moveend; against the locked world bounds that pan can never
      // land, so it looped (moveend -> pan -> moveend). keepPopupInside() clamps the card instead.
      keepInView: false,
      // Leaflet's own open-time autoPan ignores maxBounds: it overshot the locked world, then the
      // bounds snapped it back (two moveends, a visible lurch). keepPopupInside() makes that one
      // pan itself, already clamped to maxBounds, so each open moves the map at most once.
      autoPan: false,
    };
  }

  // On a short (phone) map at min zoom the locked world bounds stop auto-pan, so a popup for a
  // country near an edge would be clipped (Canada, Russia, Chile, New Zealand at 375). Clamp it
  // inside the map with an 8px inset on every side and clear of the zoom control; once shifted
  // the tip no longer points at the click, so it is hidden.
  function keepPopupInside(pop, map) {
    // Measure from the popup's own offset each time, so a later pan can also un-shift it.
    const base = L.point(pop.options.offset || [0, 7]);
    let busy = false;
    // `ahead` = how far a pan that has just started will move the card, so the clamp can be set
    // at once and the card rides that one pan straight to its final place (no jump at the end).
    const fit = (ahead) => {
      if (busy || !map.hasLayer(pop)) return;
      const sh = (ahead && ahead.x != null) ? ahead : L.point(0, 0);
      const el = pop.getElement && pop.getElement();
      if (!el || !map.getContainer) return;
      busy = true;
      try {
      // Leaflet's autoPan would pan again after every update (and fight the clamp); the clamp owns it now.
      pop.options.autoPan = false;
      if (!pop.options.offset || !L.point(pop.options.offset).equals(base)) { pop.options.offset = base; pop.update(); }
      el.classList.remove("pk-shifted");
      const box = el.querySelector(".leaflet-popup-content-wrapper") || el;
      const m = map.getContainer().getBoundingClientRect();
      const r0 = box.getBoundingClientRect();
      const r = { left: r0.left + sh.x, right: r0.right + sh.x, top: r0.top + sh.y, bottom: r0.bottom + sh.y };
      const pad = 8;
      let dx = 0, dy = 0;
      if (r.left < m.left + pad) dx = m.left + pad - r.left;
      if (r.right + dx > m.right - pad) dx = Math.max(m.left + pad - r.left, m.right - pad - r.right);
      if (r.top < m.top + pad) dy = m.top + pad - r.top;
      if (r.bottom + dy > m.bottom - pad) dy = Math.max(m.top + pad - r.top, m.bottom - pad - r.bottom);
      // keep clear of the zoom control and the floating overlay cards (layer switch, legend, count;
      // the title card fades while a popup is open): for each card it touches, take the smallest
      // slide (left, right, up or down) that stays inside the map and clear of the other cards.
      const obs = [];
      const zc = map.getContainer().querySelector(".leaflet-control-zoom");
      if (zc) obs.push(zc.getBoundingClientRect());
      const pg = map.getContainer().closest(".map-page");
      if (pg) pg.querySelectorAll(".map-overlay").forEach(o => {
        if (o.hidden || o.classList.contains("mo-hover") || (o.classList.contains("mo-title") && pg.classList.contains("popup-open"))) return;
        const cs = getComputedStyle(o);
        if (cs.position !== "absolute" || cs.display === "none" || cs.visibility === "hidden") return;
        const q = o.getBoundingClientRect();
        if (q.width && q.height && q.right > m.left && q.left < m.right && q.bottom > m.top && q.top < m.bottom) obs.push(q);
      });
      const hits = (L1, T1, R1, B1, z) => L1 < z.right + pad && R1 > z.left - pad && T1 < z.bottom + pad && B1 > z.top - pad;
      for (let pass = 0; pass < 3; pass++) {
        let moved = false;
        for (const z of obs) {
          const L1 = r.left + dx, T1 = r.top + dy, R1 = r.right + dx, B1 = r.bottom + dy;
          if (!z.width || !hits(L1, T1, R1, B1, z)) continue;
          const opts = [[z.left - pad - R1, 0], [z.right + pad - L1, 0], [0, z.top - pad - B1], [0, z.bottom + pad - T1]]
            .filter(([ax, ay]) => {
              const l2 = L1 + ax, t2 = T1 + ay, r2 = R1 + ax, b2 = B1 + ay;
              if (l2 < m.left + pad - 0.5 || r2 > m.right - pad + 0.5 || t2 < m.top + pad - 0.5 || b2 > m.bottom - pad + 0.5) return false;
              return !obs.some(o2 => o2 !== z && o2.width && hits(l2, t2, r2, b2, o2));
            })
            .sort((a, b) => Math.abs(a[0]) + Math.abs(a[1]) - Math.abs(b[0]) - Math.abs(b[1]));
          if (opts.length) { dx += opts[0][0]; dy += opts[0][1]; moved = true; }
        }
        if (!moved) break;
      }
      dx = Math.round(dx); dy = Math.round(dy);
      if (dx || dy) {
        pop.options.offset = L.point(base.x + dx, base.y + dy);
        el.classList.add("pk-shifted");
        pop.update();
      }
      } finally { busy = false; }
    };
    // The opening pan: what Leaflet's autoPan would do (same paddings), but clamped to maxBounds
    // up front, so the map moves once and never has to snap back.
    const openPan = () => {
      const el = pop.getElement && pop.getElement();
      if (!el || !map.hasLayer(pop)) return false;
      const o = pop.options, m = map.getContainer().getBoundingClientRect(), r = el.getBoundingClientRect();
      const tl = L.point(o.autoPanPaddingTopLeft || o.autoPanPadding || [5, 5]);
      const br = L.point(o.autoPanPaddingBottomRight || o.autoPanPadding || [5, 5]);
      const x = r.left - m.left, y = r.top - m.top, size = map.getSize();
      let dx = 0, dy = 0;
      if (x + r.width + br.x > size.x) dx = x + r.width - size.x + br.x;
      if (x - dx - tl.x < 0) dx = x - tl.x;
      if (y + r.height + br.y > size.y) dy = y + r.height - size.y + br.y;
      if (y - dy - tl.y < 0) dy = y - tl.y;
      if (!dx && !dy) return false;
      const z = map.getZoom();
      let c = map.containerPointToLatLng(size.divideBy(2).add([dx, dy]));
      if (map.options.maxBounds && map._limitCenter) c = map._limitCenter(c, z, map.options.maxBounds);
      const now = map.project(map.getCenter(), z), to = map.project(c, z);
      if (now.distanceTo(to) < 1) return false;
      map.panTo(c);   // the one pan; its moveend re-runs fit(), which then has nothing left to do
      fit(now.subtract(to));
      return true;
    };
    // first fit once the card is laid out; then after every pan or zoom while it is open
    // (callers open the popup first, so it is laid out now: no frame where it sits clipped)
    if (!openPan()) fit();
    const refit = () => fit();
    map.on("moveend", refit);
    pop.once("remove", () => map.off("moveend", refit));
    return pop;
  }

  // Quick-look popup: a small country card anchored on the map, so a click previews the score,
  // rank, tier and R/E before anyone leaves the page. The "View full profile" link does the nav.
  function openCountryPeek(rec, latlng, map, meta, onProfile) {
    if (typeof L === "undefined" || !rec) return;
    const t = tierOf(rec.composite);
    const tierLbl = { high: "Higher", mid: "Middle", low: "Lower" }[t] || "";
    let lead = "";
    if (rec.R != null && rec.E != null) {
      const gap = rec.E - rec.R;
      lead = gap > 0.06 ? "Its risk is driven more by conditions that could let labor exploitation run unchecked than by how exposed people are to being recruited into it."
           : gap < -0.06 ? "Its risk is driven more by how exposed people are to being recruited into forced labor than by conditions that let exploitation run unchecked."
           : "Exposure to recruitment and the conditions for exploitation weigh about equally here.";
    }
    const bar = (lbl, v) => `<div class="peek-bar"><span class="pb-l">${lbl}</span><span class="pb-track"><span class="pb-fill" style="width:${Math.min(100, (v || 0) * 100).toFixed(0)}%"></span></span><span class="pb-v">${fmt(v)}</span></div>`;
    const pb = bandText(rec);
    const html =
      `<div class="peek">` +
      `<div class="peek-head"><b>${displayName(rec.name)}</b> <span class="peek-iso">${rec.iso3}</span>${confChip(rec)}</div>` +
      `<div class="peek-score">${fmt(rec.composite)} ${tierChip(rec) || `<span class="tier tier-${t}">${tierLbl} tier</span>`}</div>` +
      `<div class="peek-meta">structural-risk score &middot; rank ${rec.rank}${pb ? ` (${pb} plausible)` : ""} of ${meta.n_scored}</div>` +
      `<div class="peek-bars">${bar("R", rec.R)}${bar("E", rec.E)}</div>` +
      (lead ? `<p class="peek-lead">${lead}</p>` : "") +
      `<a class="peek-link" href="#">View full profile &rarr;</a>` +
      `</div>`;
    const pop = L.popup(Object.assign({ className: "peek-popup", maxWidth: 252, minWidth: 212, closeButton: true }, popupPan(map)))
      .setLatLng(latlng).setContent(html).openOn(map);
    keepPopupInside(pop, map);
    const el = pop.getElement && pop.getElement();
    const link = el && el.querySelector(".peek-link");
    if (link) link.addEventListener("click", ev => { ev.preventDefault(); map.closePopup(pop); if (onProfile) onProfile(rec.iso3); });
    return pop;
  }

  // ---- Equal Earth projection ------------------------------------------------
  // Equal-area world projection (Savric, Patterson & Jenny 2018), backed by the UN General
  // Assembly in Sept 2026 as the preferred world map in place of Mercator. Leaflet ships only
  // Web Mercator, so the projection is defined here (forward formula + Newton inverse) and the basemap
  // is drawn locally as vectors: raster tile services are Mercator-only and cannot be reprojected.
  const EE_A1 = 1.340264, EE_A2 = -0.081106, EE_A3 = 0.000893, EE_A4 = 0.003796, EE_M = Math.sqrt(3) / 2;
  const EE_D2R = Math.PI / 180;
  const eeY = t => { const t2 = t * t, t6 = t2 * t2 * t2; return t * (EE_A1 + EE_A2 * t2 + t6 * (EE_A3 + EE_A4 * t2)); };
  const eeDen = t => { const t2 = t * t, t6 = t2 * t2 * t2; return EE_A1 + 3 * EE_A2 * t2 + t6 * (7 * EE_A3 + 9 * EE_A4 * t2); };
  const EE_XMAX = Math.PI / (EE_M * EE_A1);          // half-width of the map at the equator
  const EE_YMAX = eeY(Math.asin(EE_M));               // half-height (pole)
  function eeProject(lat, lng) {
    const th = Math.asin(EE_M * Math.sin(lat * EE_D2R));
    return [lng * EE_D2R * Math.cos(th) / (EE_M * eeDen(th)), eeY(th)];
  }
  function eeUnproject(x, y) {
    y = Math.max(-EE_YMAX, Math.min(EE_YMAX, y));
    let th = y;                                       // Newton iteration for theta
    for (let i = 0; i < 12; i++) {
      const d = (eeY(th) - y) / eeDen(th); th -= d;
      if (Math.abs(d) < 1e-12) break;
    }
    // longitude is NOT clamped to ±180: points beside the globe stay linear in x, which lets
    // eeBounds() express a rectangle in projected space as lat/lng corners.
    return [Math.asin(Math.sin(th) / EE_M) / EE_D2R, EE_M * x * eeDen(th) / Math.cos(th) / EE_D2R];
  }
  let _eeCRS = null;
  function eeCRS() {
    if (_eeCRS) return _eeCRS;
    const k = 1 / (2 * EE_XMAX);
    _eeCRS = L.extend({}, L.CRS.Earth, {
      code: "EqualEarth", infinite: false,
      projection: {
        project: ll => { const [x, y] = eeProject(ll.lat, ll.lng); return new L.Point(x, y); },
        unproject: pt => { const [lat, lng] = eeUnproject(pt.x, pt.y); return new L.LatLng(lat, lng); },
        bounds: L.bounds([-EE_XMAX, -EE_YMAX], [EE_XMAX, EE_YMAX]),
      },
      transformation: new L.Transformation(k, 0.5, -k, 0.5),
    });
    return _eeCRS;
  }
  // maxBounds for an Equal Earth map: full equatorial width, cropped to [south, north] latitudes.
  // (Plain lat/lng corners would clip the bulge, since ±180° is narrower away from the equator.)
  function eeBounds(south, north) {
    const sw = eeUnproject(-EE_XMAX, eeProject(south, 0)[1]);
    const ne = eeUnproject(EE_XMAX, eeProject(north, 0)[1]);
    return L.latLngBounds(sw, ne);
  }
  // Default frame: the inhabited land, not the whole ellipse. Projected x/y of mainland Alaska
  // to New Zealand, Cape Horn to north Greenland; this trims empty Pacific at
  // both sides so the continents fill the box. Zooming out still reaches the full cropped world.
  const EE_FRAME = [[-1.75, -1.04], [2.42, 1.26]];
  // Leaflet's fitBounds projects the box's NW/SE lat/lng corners, which is only right for
  // rectangular (cylindrical) grids; in Equal Earth those corners land on the curved edge.
  // So framing is computed directly in projected units: zoom = size ratio, center = midpoint.
  const EE_K = 1 / (2 * EE_XMAX);
  function eeZoomFor(map, x0, y0, x1, y1, pad) {
    const sz = map.getSize();
    const zx = Math.log2((sz.x - 2 * pad) / ((x1 - x0) * EE_K * 256));
    const zy = Math.log2((sz.y - 2 * pad) / ((y1 - y0) * EE_K * 256));
    return Math.min(zx, zy);
  }
  // insetsFn (optional, 2026.11.26): () => {l, t, r, b} px of the map covered by floating
  // overlay cards, or null. The land frame is then fitted into the uncovered part, and maxBounds is
  // widened by those insets (the container is ocean-coloured, so the extra room reads as sea), so
  // the land can sit clear of a card even at minimum zoom instead of being pinned under it.
  function eeFit(map, south, north, insetsFn) {
    const [[x0, y0], [x1, y1]] = EE_FRAME;
    const wy0 = eeProject(south, 0)[1], wy1 = eeProject(north, 0)[1];
    const frame = () => {
      const sz = map.getSize();
      if (!sz.x || !sz.y) return;
      map._eeFraming = true;
      const ins = (insetsFn && insetsFn()) || null;
      if (!ins) {
        const z = eeZoomFor(map, x0, y0, x1, y1, 6);
        if (insetsFn) map.setMaxBounds(eeBounds(south, north));   // back from a wide layout
        map.setMinZoom(Math.min(z, eeZoomFor(map, -EE_XMAX, wy0, EE_XMAX, wy1, 0)));
        const [lat, lng] = eeUnproject((x0 + x1) / 2, (y0 + y1) / 2);
        map.setView([lat, lng], z, { animate: false });
        map._eeFraming = false;
        return;
      }
      const w = sz.x - ins.l - ins.r, h = sz.y - ins.t - ins.b;
      const z = Math.min(Math.log2(w / ((x1 - x0) * EE_K * 256)), Math.log2(h / ((y1 - y0) * EE_K * 256)));
      const s = 256 * Math.pow(2, z) * EE_K;              // px per projected unit at z
      // widen the locked world by the covered strips, so the frame below is reachable
      const sw = eeUnproject(-EE_XMAX - ins.l / s, wy0 - ins.b / s), ne = eeUnproject(EE_XMAX + ins.r / s, wy1 + ins.t / s);
      map.setMaxBounds(L.latLngBounds(sw, ne));
      map.setMinZoom(Math.min(z, eeZoomFor(map, -EE_XMAX, wy0, EE_XMAX, wy1, 0)));
      // frame midpoint sits at the center of the free area, not of the container
      const cx = (x0 + x1) / 2 + (ins.r - ins.l) / 2 / s, cy = (y0 + y1) / 2 - (ins.b - ins.t) / 2 / s;
      const [lat, lng] = eeUnproject(cx, cy);
      map.setView([lat, lng], z, { animate: false });
      map._eeFraming = false;
    };
    frame();
    // Re-frame whenever the container's size settles or changes (pages size some maps with CSS
    // after Leaflet initialises), until the reader moves the map themselves.
    let touched = false;
    map.on("dragstart", () => { touched = true; });
    map.on("zoomstart", () => { if (!map._eeFraming) touched = true; });
    const refit = () => { if (!touched) { map._eeFraming = true; frame(); map._eeFraming = false; } };
    map.on("resize", refit);
    map.whenReady(() => setTimeout(() => { map.invalidateSize(); refit(); }, 120));
    window.addEventListener("resize", () => map.invalidateSize());
    return refit;   // callers re-frame once their overlays have their real size
  }

  // Vector basemap matching the old Esri gray canvas colours: ocean = the globe's outline,
  // land = world-atlas countries (Antarctica dropped; it sits below every map's crop), both in a non-interactive pane under the data layers.
  const ATLAS_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json";
  function equalEarthBase(map, theme) {
    const dark = theme === "dark";
    const ocean = dark ? "#232227" : "#d0cfd4", land = dark ? "#3f3f41" : "#eaeaea";
    // The container IS the ocean: the space beyond the projection's curved edge and the
    // latitude crop reads as one continuous sea, so no oval outline or flat cut shows.
    map.getContainer().style.setProperty("background", ocean, "important"); // beats styles.css .leaflet-container !important
    const pane = map.createPane("eeBase");
    pane.style.zIndex = 250; pane.style.pointerEvents = "none";
    const edge = [];
    for (let lat = -90; lat <= 90; lat += 1) edge.push([lat, -180]);
    for (let lat = 90; lat >= -90; lat -= 1) edge.push([lat, 180]);
    L.polygon(edge, { pane: "eeBase", interactive: false, stroke: false, fillColor: ocean, fillOpacity: 1 }).addTo(map);
    fetch(ATLAS_URL).then(r => r.json()).then(atlas => {
      const fc = splitAntimeridian(topojson.feature(atlas, atlas.objects.countries));
      fc.features = fc.features.filter(f => (f.properties && f.properties.name) !== "Antarctica");
      L.geoJSON(fc, { pane: "eeBase", interactive: false, style: { stroke: false, fillColor: land, fillOpacity: 1 } }).addTo(map);
    }).catch(() => {});
    if (map.attributionControl) {
      map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>'); // no flag, slate link
      map.attributionControl.addAttribution("Equal Earth projection");
    }
  }

  // Atlas-name (lowercased) -> the score-table name (lowercased). against
  // world-atlas@2 countries-110m.json and data/scores.json. Names absent from the 110m atlas
  // (small island states, e.g. Cabo Verde, Maldives, Singapore, Malta, Mauritius) have no
  // polygon at this resolution and correctly render as no-data; they are not faked.
  const ATLAS_ALIAS = {
    "united states of america": "united states",
    "dem. rep. congo": "congo, the democratic republic of the",
    "central african rep.": "central african republic",
    "dominican rep.": "dominican republic",
    "s. sudan": "south sudan",
    "eq. guinea": "equatorial guinea",
    "bosnia and herz.": "bosnia and herzegovina",
    "macedonia": "north macedonia",
    "palestine": "palestine, state of",
    "russia": "russian federation",
    "brunei": "brunei darussalam",
    "turkey": "türkiye",
    "w. sahara": "western sahara",
    "solomon is.": "solomon islands",
    "antigua and barb.": "antigua and barbuda",
    "são tomé and principe": "sao tome and principe",
  };

  // Display names for map hovers and popups (2026.11.26). world-atlas abbreviates
  // ("Dem. Rep. Congo", "St. Vin. and Gren."), the score table keeps ISO's inverted forms
  // ("Congo, The Democratic Republic of the") and IPUMS has a few spellings of its own. Display only:
  // joins still use the raw names.
  const FULL_NAME = {
    "congo, the democratic republic of the": "Democratic Republic of the Congo", "dem. rep. congo": "Democratic Republic of the Congo",
    "palestine, state of": "State of Palestine", "micronesia, federated states of": "Federated States of Micronesia",
    "holy see (vatican city state)": "Holy See", "vatican": "Holy See",
    "central african rep.": "Central African Republic", "dominican rep.": "Dominican Republic", "s. sudan": "South Sudan",
    "eq. guinea": "Equatorial Guinea", "bosnia and herz.": "Bosnia and Herzegovina", "w. sahara": "Western Sahara",
    "n. cyprus": "Northern Cyprus", "solomon is.": "Solomon Islands", "antigua and barb.": "Antigua and Barbuda",
    "st. kitts and nevis": "Saint Kitts and Nevis", "st. vin. and gren.": "Saint Vincent and the Grenadines",
    "united states of america": "United States", "macedonia": "North Macedonia", "kyrghzstan": "Kyrgyzstan",
    "côte d'ivoire": "Côte d'Ivoire", "marshall is.": "Marshall Islands", "n. mariana is.": "Northern Mariana Islands",
    "cayman is.": "Cayman Islands", "cook is.": "Cook Islands", "faeroe is.": "Faroe Islands", "falkland is.": "Falkland Islands",
    "british virgin is.": "British Virgin Islands", "u.s. virgin is.": "U.S. Virgin Islands", "turks and caicos is.": "Turks and Caicos Islands",
    "pitcairn is.": "Pitcairn Islands", "wallis and futuna is.": "Wallis and Futuna", "fr. polynesia": "French Polynesia",
    "fr. s. antarctic lands": "French Southern and Antarctic Lands", "s. geo. and the is.": "South Georgia and the South Sandwich Islands",
    "br. indian ocean ter.": "British Indian Ocean Territory", "indian ocean ter.": "Australian Indian Ocean Territories",
    "heard i. and mcdonald is.": "Heard Island and McDonald Islands", "ashmore and cartier is.": "Ashmore and Cartier Islands",
    "st. pierre and miquelon": "Saint Pierre and Miquelon", "st-barthélemy": "Saint Barthélemy", "st-martin": "Saint Martin",
  };
  const displayName = s => (s && FULL_NAME[String(s).toLowerCase()]) || s || "";

  // ================= COMPOSITE MAP =================
  // Country polygons from world-atlas (CDN), shaded by v0_4_spu_w05_composite.
  function compositeMap(elId, opts = {}) {
    const el = document.getElementById(elId);
    if (!el || typeof L === "undefined") return;
    // opts.static: a picture, not a tool (home page). No pan, zoom or tooltips; the page lays a
    // link over it that opens the Explore page, where the context and caveats live.
    const still = !!opts.static;
    const map = L.map(elId, {
      scrollWheelZoom: false, doubleClickZoom: !still,
      dragging: !still, touchZoom: !still, boxZoom: !still, keyboard: !still, zoomControl: !still,
      minZoom: 0, zoomSnap: 0, maxZoom: 6, attributionControl: true,
      crs: eeCRS(), maxBounds: eeBounds(-60, 85), maxBoundsViscosity: 1.0,
    });
    eeFit(map, -60, 85);
    // Equal Earth vector basemap (light): muted land on gray ocean, no labels.
    equalEarthBase(map, "light");
    const tip = makeTip(el);

    Promise.all([
      loadScores(),
      fetch("https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json").then(r => r.json()),
    ]).then(([scores, atlas]) => {
      const meta = scores.meta;
      const byName = {};
      scores.countries.forEach(c => { byName[c.name.toLowerCase()] = c; });
      const geo = splitAntimeridian(topojson.feature(atlas, atlas.objects.countries));

      function recFor(feat) {
        const nm = (feat.properties && feat.properties.name || "").toLowerCase();
        if (byName[nm]) return byName[nm];
        const a = ATLAS_ALIAS[nm];
        return a ? byName[a] : null;
      }

      const vmax = 1.0; // honest fixed domain: 1.0 is the theoretical worst
      const layer = L.geoJSON(geo, {
        style: f => {
          const rec = recFor(f);
          const v = rec && rec.scored ? rec.composite : null;
          return { color: "#888", weight: 0.4, fillColor: rampColor(v, vmax), fillOpacity: v === null ? 0.0 : 0.88 };
        },
        interactive: !still,
        onEachFeature: (f, lyr) => {
          if (still) return;
          const rec = recFor(f);
          lyr.on("mousemove", e => {
            const nm = f.properties.name;
            let html;
            if (rec && rec.scored) {
              const b = bandText(rec);
              html = `<b>${displayName(rec.name)}</b><br>Structural risk score <span class="v">${fmt(rec.composite)}</span><br>Rank ${rec.rank}${b ? ` <span class="muted">(band ${b})</span>` : ""} of ${meta.n_scored}` +
                (rec.low_confidence ? `<br><span class="muted">Lower-confidence score (${(rec.n_domains || 11) - rec.domains_not_scored} of ${rec.n_domains || 11} domains)</span>` : "");
            } else {
              html = `<b>${nm}</b><br><span class="muted">Not scored: data too thin for a fair comparison</span>`;
            }
            tip.show(html, e.originalEvent.clientX, e.originalEvent.clientY);
            lyr.setStyle({ weight: 1.2, color: "#1a1814" }); lyr.bringToFront();
          });
          lyr.on("mouseout", () => { tip.hide(); layer.resetStyle(lyr); });
          lyr.on("click", () => {
            if (rec && rec.scored && opts.onClick) opts.onClick(rec);
          });
        },
      }).addTo(map);

      if (opts.onReady) opts.onReady({ scores, meta });
      // settle sizing in case the container got its height from CSS after the map initialised
      setTimeout(() => map.invalidateSize(), 60);
      window.addEventListener("resize", () => map.invalidateSize());
    }).catch(err => {
      el.innerHTML = `<div class="slot-empty"><h3>Map could not load</h3><p>The base geometry is fetched from a public map service. ${err}</p></div>`;
    });
  }

  // ================= SUBNATIONAL MAP =================
  // admin-1 risk surface from data/admin1_risk.topojson (prop "risk").
  function subnationalMap(elId) {
    const el = document.getElementById(elId);
    if (!el || typeof L === "undefined") return;
    const map = L.map(elId, {
      scrollWheelZoom: false, doubleClickZoom: true,
      minZoom: 0, zoomSnap: 0, maxZoom: 7,
      crs: eeCRS(), maxBounds: eeBounds(-60, 85), maxBoundsViscosity: 1.0,
    });
    eeFit(map, -60, 85);
    // Dark Equal Earth basemap makes the lit-up risk surface read as a coherent layer rather
    // than a scatter of pale patches on white — the subnational story is the headline, so it must pop.
    equalEarthBase(map, "dark");
    const tip = makeTip(el);

    fetch(rel("data/admin1_risk.topojson")).then(r => r.json()).then(topo => {
      const obj = topo.objects[Object.keys(topo.objects)[0]];
      const geo = splitAntimeridian(topojson.feature(topo, obj));
      // observed risk range for the stretch (subnational surface tops ~0.78)
      let lo = 1, hi = 0, nScored = 0;
      geo.features.forEach(f => { const v = f.properties.risk; if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); nScored++; } });
      const layer = L.geoJSON(geo, {
        style: f => {
          const v = f.properties.risk;
          if (v == null) {
            // covered-but-no-reliable-sample regions: a faint outline so the surface reads as
            // a continuous mapped layer, but they stay visibly distinct from scored regions.
            return { color: "#6b6760", weight: 0.3, fillColor: "#3a3833", fillOpacity: 0.35 };
          }
          return { color: "#1a1814", weight: 0.3, fillColor: rampStretch(v, lo, hi), fillOpacity: 0.92 };
        },
        onEachFeature: (f, lyr) => {
          const p = f.properties;
          lyr.on("mousemove", e => {
            let html = `<b>${p.name || p.cntry}</b><br><span class="muted">${p.cntry}</span>`;
            if (p.risk != null) html += `<br>Local risk surface <span class="v">${fmt(p.risk)}</span>`;
            else html += `<br><span class="muted">Mapped here, but the local census sample is too thin for a reliable estimate</span>`;
            tip.show(html, e.originalEvent.clientX, e.originalEvent.clientY);
            lyr.setStyle({ weight: 1.1, color: "#fff" });
            lyr.bringToFront();
          });
          lyr.on("mouseout", () => { tip.hide(); layer.resetStyle(lyr); });
        },
      }).addTo(map);
      // A small caption baked onto the map confirms the layer drew its full population.
      const ctrl = L.control({ position: "bottomleft" });
      ctrl.onAdd = function () {
        const d = L.DomUtil.create("div", "map-inset-note");
        d.innerHTML = `${nScored.toLocaleString()} regions on the risk surface`;
        return d;
      };
      ctrl.addTo(map);
    }).catch(err => {
      el.innerHTML = `<div class="slot-empty"><h3>Subnational layer could not load</h3><p>${err}</p></div>`;
    });
  }

  // ================= PER-DOMAIN RISK CIRCLES =================
  // Phase order + display copy for the per-domain breakdown. Recruitment + Exploitation
  // domains aggregate (equal-weight) into R and E; Monetization is a LENS, never in the
  // published score (locked rule 7), so it is shown separately and labelled as such.
  const PHASE_ORDER = ["Recruitment", "Exploitation", "Monetization"];
  const PHASE_COPY = {
    Recruitment: { head: "Recruitment: who is made vulnerable", note: "averages into R", gloss: "phase-R" },
    Exploitation: { head: "Exploitation: where it runs unchecked", note: "averages into E", gloss: "phase-E" },
    Monetization: { head: "Monetization: how proceeds are hidden", lens: "lens, not in the score", gloss: "monetization-lens" },
  };
  // Disc size encodes risk too (28–56px) so high-risk domains read larger as well as darker;
  // shade is the YlOrRd composite ramp. Not-scored domains are hatched grey discs (never 0).
  function domDisc(d) {
    if (!d || d.scored !== true || d.score === null || d.score === undefined) {
      return `<div class="dom-disc-wrap"><div class="dom-disc dom-na" style="width:34px;height:34px"
        title="Not scored: too little data clears the coverage floor; never read as zero">
        <span class="dom-num">n/a</span></div></div>`;
    }
    const v = Math.max(0, Math.min(1, d.score));
    const size = (28 + v * 28).toFixed(0);             // 28..56 px
    const fill = rampColor(v, 1.0);                     // YlOrRd, anchored to 0..1
    const dark = v >= 0.5;                              // pick legible number colour
    return `<div class="dom-disc-wrap"><div class="dom-disc"
      style="width:${size}px;height:${size}px;background:${fill}"
      title="${d.label}: ${fmt(d.score)}${d.low_conf ? " (low confidence)" : ""}${(d.modeled_input && Array.isArray(d.interval)) ? `; includes 1 modeled estimate (80% interval ${fmt(d.interval[0], 3)}–${fmt(d.interval[1], 3)})` : ""}">
      <span class="dom-num" style="color:${dark ? "#fff" : "#1a1814"}">${fmt(d.score)}</span></div></div>`;
  }
  function domCell(d) {
    const lc = (d && d.scored && d.low_conf) ? `<span class="dom-lc">low confidence</span>` : "";
    const ns = (d && d.scored !== true) ? `<span class="dom-ns">not scored</span>` : "";
    const mod = (d && d.modeled_input) ? `<span class="dom-mod">modeled estimate</span>` : "";
    const modNote = (d && d.modeled_input && Array.isArray(d.interval))
      ? `<div class="dom-mod-note">includes ${d.modeled_n || 1} modeled estimate of ${d.n_signals || ""} signals · 80% interval ${fmt(d.interval[0], 3)}–${fmt(d.interval[1], 3)}</div>` : "";
    const has = d && d.key && GLOSSARY[d.key];
    const attrs = has ? ` data-gloss="${d.key}" role="button" tabindex="0" aria-label="${d.label}: what this domain measures and where its data come from"` : "";
    const cue = has ? `<span class="gloss-i" aria-hidden="true">i</span>` : "";
    return `<div class="dom-cell${has ? " has-gloss" : ""}"${attrs}>${domDisc(d)}
      <div class="dom-label">${d ? d.label : ""}${cue}${lc}${ns}${mod}</div>${modNote}</div>`;
  }
  function renderDomainCircles(iso, domAll, mountEl) {
    if (!mountEl) return;
    const rec = domAll && domAll[iso];
    if (!rec) { mountEl.innerHTML = ""; return; }
    // group by phase
    const byPhase = { Recruitment: [], Exploitation: [], Monetization: [] };
    Object.keys(rec).forEach(slug => {
      const d = rec[slug];
      d.key = slug;
      if (byPhase[d.phase]) byPhase[d.phase].push(d);
    });
    const legend = `
      <div class="dom-legend">
        <span class="lg-item">lower risk
          <span class="ramp" aria-hidden="true">${RAMP.map(c => `<span style="background:${c}"></span>`).join("")}</span>
          higher risk</span>
        <span class="lg-item"><span class="lg-dot na"></span> not scored (never zero)</span>
        <span class="lg-item">larger / darker = higher structural risk</span>
      </div>`;
    let html = `<h3>Risk across each domain</h3>
      <p class="muted" style="margin-top:0"><small>Each circle is one structural domain; its size and shade show how strongly that condition is present, on the same scale as the score. Recruitment domains average into R and Exploitation domains into E; Monetization is shown as a lens and is not part of the published score. Domains flagged low-confidence run on thin or partial data; not-scored domains are left grey rather than counted as zero.</small></p>
      <div class="cp-domains">`;
    PHASE_ORDER.forEach(phase => {
      const cells = byPhase[phase];
      if (!cells.length) return;
      // stable display order: highest risk first, not-scored last
      cells.sort((a, b) => {
        const av = (a.scored && a.score != null) ? a.score : -1;
        const bv = (b.scored && b.score != null) ? b.score : -1;
        return bv - av;
      });
      const cp = PHASE_COPY[phase];
      const noteHtml = cp.lens
        ? `<span class="phase-note phase-lens">${cp.lens}</span>`
        : `<span class="phase-note">${cp.note}</span>`;
      const headAttrs = cp.gloss ? ` class="has-gloss" data-gloss="${cp.gloss}" role="button" tabindex="0"` : "";
      const headCue = cp.gloss ? `<span class="gloss-i" aria-hidden="true">i</span>` : "";
      html += `<div class="dom-phase">
        <div class="cp-phase-head"><h4${headAttrs}>${cp.head}${headCue}</h4>${noteHtml}</div>
        <div class="dom-grid">${cells.map(domCell).join("")}</div>
      </div>`;
    });
    html += `</div>${legend}`;
    mountEl.innerHTML = html;
  }

  // ================= DOMAIN RADAR (profile) =================
  // A spider/radar chart of the per-domain scores so a reader sees a country's structural
  // "shape" — which domains are strongest — at a glance. The filled polygon spans the 11
  // Recruitment + Exploitation domains that drive the score; the 2 Monetization domains are
  // drawn as distinct points (a lens, not in the composite). Axis labels open the glossary.
  function renderRadar(rec, domAll, mountEl) {
    if (!mountEl) return;
    const recDoms = domAll && domAll[rec.iso3];
    if (!recDoms) { mountEl.innerHTML = ""; return; }
    const order = [];
    PHASE_ORDER.forEach(ph => Object.keys(recDoms).forEach(slug => {
      if (recDoms[slug].phase === ph) order.push(Object.assign({ slug }, recDoms[slug]));
    }));
    const N = order.length;
    if (!N) { mountEl.innerHTML = ""; return; }
    if (!order.some(d => d.scored === true && d.score != null)) {
      mountEl.innerHTML = `<h3>Domain shape: what is strongest here</h3>${NO_SURFACE("surface", "st-radar")}`;
      return;
    }
    const W = 600, H = 470, cx = 300, cy = 235, R = 150;
    const ang = i => (-90 + i * 360 / N) * Math.PI / 180;
    const pt = (i, rad) => [cx + Math.cos(ang(i)) * rad, cy + Math.sin(ang(i)) * rad];
    const f1 = n => n.toFixed(1);
    const val = d => (d.scored === true && d.score != null) ? Math.max(0, Math.min(1, d.score)) : 0;
    let g = "";
    // concentric grid rings (0.25 .. 1.0)
    [0.25, 0.5, 0.75, 1].forEach(rr => {
      g += `<polygon class="radar-ring" fill="none" stroke="#e2dccd" points="${order.map((_, i) => pt(i, rr * R).map(f1).join(",")).join(" ")}"></polygon>`;
    });
    // spokes + axis labels (long labels wrap to two balanced lines; labels open the glossary)
    order.forEach((d, i) => {
      const isLens = d.phase === "Monetization";
      const [ex, ey] = pt(i, R);
      g += `<line class="radar-spoke${isLens ? " radar-spoke-lens" : ""}" stroke="#e2dccd" x1="${cx}" y1="${cy}" x2="${f1(ex)}" y2="${f1(ey)}"></line>`;
      const [lx, ly] = pt(i, R + 13);
      const cosA = Math.cos(ang(i));
      const anchor = Math.abs(cosA) < 0.34 ? "middle" : (cosA > 0 ? "start" : "end");
      const words = d.label.split(" ");
      let lines = [d.label];
      if (d.label.length > 15 && words.length > 1) {
        let b = 1, bd = 1e9;
        for (let k = 1; k < words.length; k++) {
          const diff = Math.abs(words.slice(0, k).join(" ").length - words.slice(k).join(" ").length);
          if (diff < bd) { bd = diff; b = k; }
        }
        lines = [words.slice(0, b).join(" "), words.slice(b).join(" ")];
      }
      const LH = 10, first = -((lines.length - 1) / 2) * LH;
      const tsp = lines.map((ln, k) => `<tspan x="${f1(lx)}" dy="${k === 0 ? first : LH}">${ln}</tspan>`).join("");
      const has = GLOSSARY[d.slug];
      const attrs = has ? ` data-gloss="${d.slug}" role="button" tabindex="0"` : "";
      g += `<text class="radar-axis${isLens ? " radar-axis-lens" : ""}${has ? " has-gloss" : ""}"${attrs} x="${f1(lx)}" y="${f1(ly)}" text-anchor="${anchor}" dominant-baseline="middle">${tsp}</text>`;
    });
    // filled polygon over the score domains (Recruitment + Exploitation only)
    const scoreIdx = order.map((d, i) => d.phase !== "Monetization" ? i : -1).filter(i => i >= 0);
    const polyPts = scoreIdx.map(i => pt(i, val(order[i]) * R).map(f1).join(",")).join(" ");
    const fill = rampColor(rec.composite || 0.4, 1.0);
    g += `<polygon class="radar-area" points="${polyPts}" style="fill:${fill};fill-opacity:0.32;stroke:${fill};stroke-width:1.5"></polygon>`;
    // vertices (all domains): scored dot at value; not-scored hollow at center; lens distinct
    order.forEach((d, i) => {
      const scored = d.scored === true && d.score != null;
      const isLens = d.phase === "Monetization";
      const [vx, vy] = pt(i, val(d) * R);
      const cls = !scored ? "radar-dot radar-dot-na" : (isLens ? "radar-dot radar-dot-lens" : "radar-dot");
      const paint = !scored ? `fill="#f4efe5" stroke="#a89f8d" stroke-width="1"`
        : (isLens ? `fill="#f4efe5" stroke="#1a1814" stroke-width="1.2"` : `fill="#1a1814"`);
      const px = scored ? f1(vx) : cx, py = scored ? f1(vy) : cy;
      const tip = scored
        ? `${d.label}: ${fmt(d.score)}${d.low_conf ? " (low confidence)" : ""}${isLens ? " (lens, not in score)" : ""}`
        : `${d.label}: not scored, no data, never zero`;
      g += `<circle class="${cls}" ${paint} cx="${px}" cy="${py}" r="3.1"><title>${tip}</title></circle>`;
    });
    // scale ticks on the top spoke
    g += `<text class="radar-scale" x="${cx + 3}" y="${f1(cy - 0.5 * R)}">0.5</text><text class="radar-scale" x="${cx + 3}" y="${f1(cy - R + 3)}">1.0</text>`;
    const naN = order.filter(d => !(d.scored === true && d.score != null)).length;
    mountEl.innerHTML =
      `<h3>Domain shape: what is strongest here</h3>
       <p class="muted" style="margin-top:0"><small>Each spoke is one structural domain; the further a point reaches from the center, the more strongly that condition is present (0 at the center; 1.0, the theoretical worst, at the rim). The longest spokes are this country's strongest structural-risk domains. The shaded shape spans the Recruitment + Exploitation domains that drive the score; the two italic Monetization spokes are separate points (a lens, not in the score). Click a domain name for its definition.${naN ? " Domains with no data sit at the center, marked: not measured, never zero." : ""}</small></p>
       <div class="radar-wrap"><svg viewBox="0 0 ${W} ${H}" class="radar-svg" role="img" aria-label="Radar chart of ${rec.name} structural-risk domains">${g}</svg></div>
       <p class="muted" style="text-align:center;margin-top:2px"><small><a href="${pageHref("simulate.html")}#${rec.iso3}">Drag these domains and watch the score move, in the simulation &rarr;</a></small></p>`;
  }

  // ================= COUNTRY PANEL =================
  // Renders the full per-country profile: composite, rank, tier, the two REAL components
  // (R, E), how they combine (the real geometric-mean operator), and rank neighbors for context.
  function renderCountryPanel(rec, meta, mountId, all) {
    const mount = document.getElementById(mountId);
    if (!mount) return;
    if (!rec) { mount.innerHTML = ""; return; }
    if (rec.composite == null) {
      mount.innerHTML = `
      <div class="cp-head"><h2>${rec.name} <span style="font-size:0.78rem;color:var(--ink-faint);letter-spacing:0.04em">${rec.iso3}</span></h2>
        <span class="cp-rank"><span class="tier tier-none">Not scored</span></span></div>
      <div class="cp-body">${NO_SURFACE("score", "st-profile")}
        <p class="muted"><small>Too few of this country&rsquo;s domains clear the coverage floor for a fair comparison, so it carries no score and no rank rather than a misleading number. See <a href="${pageHref("limitations.html")}">Limitations &amp; sources</a>.</small></p></div>`;
      return;
    }
    const bar = (label, v, note) => `
      <div class="sb2">
        <div class="top"><span>${label}${note ? `<small>${note}</small>` : ""}</span><b>${fmt(v)}</b></div>
        <div class="trk"><div class="fil" style="width:calc((100% - 4px) * ${Math.max(0, Math.min(1, v || 0)).toFixed(4)})"></div></div>
      </div>`;
    const tier = tierOf(rec.composite);
    const tierLbl = { high: "Higher", mid: "Middle", low: "Lower" }[tier] || "";
    // honest read of which half carries the score
    let lean = "";
    if (rec.R != null && rec.E != null) {
      const gap = rec.E - rec.R;
      if (gap > 0.06) lean = " Here the score is carried more by the <strong>conditions that let exploitation run unchecked</strong> than by vulnerability to recruitment.";
      else if (gap < -0.06) lean = " Here the score is carried more by <strong>vulnerability to recruitment</strong> than by the conditions for unchecked exploitation.";
      else lean = " Here the two halves are <strong>roughly balanced</strong>.";
    }
    // rank neighbors
    let neigh = "";
    if (all) {
      const scored = all.filter(c => c.scored).sort((a, b) => a.rank - b.rank);
      const i = scored.findIndex(c => c.iso3 === rec.iso3);
      const up = i > 0 ? scored[i - 1] : null, dn = i < scored.length - 1 ? scored[i + 1] : null;
      const sameTier = (up && tierOf(up.composite) === tier) || (dn && tierOf(dn.composite) === tier);
      neigh = `<p class="muted"><small>Ranked just below ${up ? `<a href="#${up.iso3}">${up.name}</a> (${fmt(up.composite)})` : "&mdash;"} and just above ${dn ? `<a href="#${dn.iso3}">${dn.name}</a> (${fmt(dn.composite)})` : "&mdash;"}.${sameTier && bandText(rec) ? " Rank bands overlap within a tier, so differences of a few places are not meaningful." : ""}</small></p>`;
    }
    // uncertainty whisker: where this rank can plausibly sit (absent on legacy data)
    const stab = rec.tier_stability != null
      ? ` In 10,000 perturbed re-scorings, ${rec.name} stayed in the ${tierLbl} tier ${Math.round(rec.tier_stability * 100)}% of the time.` : "";
    const bandBlock = bandText(rec) ? `
        <div class="cp-band">
          ${bandBar(rec, meta)}
          <div class="cp-band-axis"><span>rank 1 (highest risk)</span><span>rank ${meta.n_scored}</span></div>
          <p class="muted" style="margin:2px 0 0"><small>The shaded span is the 90% plausible band for this rank (${bandText(rec)}) when the inputs and the R&ndash;E weight are perturbed within measurement uncertainty.${stab}</small></p>
        </div>` : "";
    // lower-confidence note naming the unscored domains
    const confNote = rec.low_confidence && rec.not_scored_domains && rec.not_scored_domains.length
      ? `<p class="muted"><small><strong>Lower-confidence score.</strong> ${rec.name}&rsquo;s composite rests on ${(rec.n_domains || 11) - rec.domains_not_scored} of ${rec.n_domains || 11} domains. Not scored (no data, never zero): ${rec.not_scored_domains.map(s => s.replace(/-/g, " ")).join("; ")}. Its rank band is computed with wider noise accordingly.</small></p>` : "";
    const gm = Math.sqrt((rec.R || 0) * (rec.E || 0));
    mount.innerHTML = `
      <div class="cp-head">
        <h2>${rec.name} <span style="font-size:0.78rem;color:var(--ink-faint);letter-spacing:0.04em">${rec.iso3}</span></h2>
        <span class="cp-score">${fmt(rec.composite)}</span>
        <span class="cp-rank">${tierChip(rec)} &middot; structural risk score &middot; ${rankLine(rec, meta)}${confChip(rec)}</span>
      </div>
      <div class="cp-body">
        ${bandBlock}
        ${confNote}
        <p class="muted" style="margin-top:0">A score closer to 1.0 means more of the conditions that enable forced labor are present together. The highest real-country score is near ${fmt(meta.composite_max)}; 1.0 is a theoretical worst, not an observed one. Mid-table ranks are tightly packed; read the tier, not the exact position.${lean}</p>
        <h3>The two components that combine into this score</h3>
        <div class="cp-bars">
          ${bar("Vulnerability to recruitment (R)", rec.R, "who is exposed: poverty, displacement, weak legal protection")}
          ${bar("Conditions for unchecked exploitation (E)", rec.E, "weak enforcement, high-risk sectors, blocked exit")}
        </div>
        <div class="note tight" style="margin-top:2px">
          <small><strong>How they combine.</strong> The published score is the <em>geometric mean</em> of the two: &radic;(R &times; E) = &radic;(${fmt(rec.R)} &times; ${fmt(rec.E)}) = <strong>${fmt(gm)}</strong>. Both halves are separately necessary, so a country low on either is pulled down, but a single sparse half does not annihilate the score. How proceeds are hidden (the third part of the frame) feeds the intervention map, not this published risk score.</small>
        </div>
        <div id="cp-radar" data-iso="${rec.iso3}"></div>
        <div id="cp-domain-circles" data-iso="${rec.iso3}"></div>
        ${neigh}
        <p class="muted"><small>Confidence varies by country with data coverage; thinly-covered countries are not scored at all rather than assigned a misleading number. See where this concentrates and which levers are most structurally relevant on the <a href="${pageHref("intervention.html")}#${rec.iso3}">Intervention</a> page, or open the <a href="${pageHref("simulate.html")}#${rec.iso3}">simulation</a> to watch the score move as you change the structural assumptions.</small></p>
      </div>`;
    // Fill the per-domain circles asynchronously (data/domains.json). The mount lives
    // inside the panel just written; it is re-queried by id under the mount to stay scoped.
    const radarEl = mount.querySelector("#cp-radar");
    const circlesEl = mount.querySelector("#cp-domain-circles");
    if (circlesEl || radarEl) {
      loadDomains().then(dom => {
        // guard against a later selection having replaced the panel before resolution
        if (radarEl && radarEl.isConnected) renderRadar(rec, dom, radarEl);
        if (circlesEl && circlesEl.isConnected) renderDomainCircles(rec.iso3, dom, circlesEl);
      });
    }
  }

  // ================= COUNTRY PICKER =================
  // Supports deep-linking via location.hash (#ISO3) and keeps the hash in sync on change.
  function buildPicker(selectId, panelId) {
    return loadScores().then(scores => {
      const sel = document.getElementById(selectId);
      if (!sel) return scores;
      const scored = scores.countries.filter(c => c.scored).sort((a, b) => a.name.localeCompare(b.name));
      sel.innerHTML = `<option value="">Select a country…</option>` +
        scored.map(c => `<option value="${c.iso3}">${c.name}</option>`).join("");
      const show = iso => {
        const rec = scores.countries.find(c => c.iso3 === iso);
        if (rec) { sel.value = iso; renderCountryPanel(rec, scores.meta, panelId, scores.countries); }
      };
      sel.addEventListener("change", () => {
        if (sel.value) { history.replaceState(null, "", "#" + sel.value); show(sel.value); }
      });
      window.addEventListener("hashchange", () => {
        const iso = (location.hash || "").replace("#", "").toUpperCase();
        if (iso) show(iso);
      });
      const initial = (location.hash || "").replace("#", "").toUpperCase();
      if (initial && scores.countries.some(c => c.iso3 === initial)) {
        show(initial);   // an unscored country opens its no-score state, not a different country
      } else {
        // no deep-link: open the top-ranked country so the centerpiece isn't blank on load
        const top = scores.countries.filter(c => c.scored).sort((a, b) => a.rank - b.rank)[0];
        if (top) show(top.iso3);
      }
      return scores;
    });
  }

  // ================= RANKINGS / COVERAGE WIDGETS =================
  function fillMeta(scores) {
    document.querySelectorAll("[data-meta]").forEach(node => {
      const k = node.getAttribute("data-meta");
      const m = scores.meta;
      const map = {
        n_scored: m.n_scored, n_universe: m.n_universe,
        composite_max: fmt(m.composite_max), composite_min: fmt(m.composite_min),
      };
      if (k in map) node.textContent = map[k];
    });
  }
  function fillTopBottom(scores) {
    const scored = scores.countries.filter(c => c.scored).sort((a, b) => b.composite - a.composite);
    const top = scored.slice(0, 10), bottom = scored.slice(-10).reverse();
    const row = c => {
      const b = bandText(c);
      return `<tr><td class="num rank-cell">${String(c.rank).padStart(2, "0")}${b ? `<span class="rank-band">${b}</span>` : ""}</td><td>${c.name}${confChip(c)}</td><td class="num">${fmt(c.composite)}</td></tr>`;
    };
    const t = document.getElementById("top-list"); if (t) t.innerHTML = top.map(row).join("");
    const b = document.getElementById("bottom-list"); if (b) b.innerHTML = bottom.map(row).join("");
  }

  // ================= FULL RANKINGS TABLE =================
  // Searchable + sortable table of every scored country, plus the unscored set shown honestly.
  // Tier cut thresholds (0.281 / 0.402) are FROZEN at the registration-stage terciles
  // (docs/validation/validation_results_v2_v03.json, uncertainty.tier_cut_thresholds) and are
  // deliberately not re-derived per build — banding thresholds are fixed at registration (docs/METHODS.md §7).
  // Tiers are reported, not precise mid-table ranks, per that pass.
  const TIER_CUT = [0.281, 0.402];
  function tierOf(v) {
    if (v == null) return null;
    if (v >= TIER_CUT[1]) return "high";
    if (v >= TIER_CUT[0]) return "mid";
    return "low";
  }
  const TIER_LABEL = { high: "Higher", mid: "Middle", low: "Lower" };

  // ---- uncertainty helpers (Monte-Carlo rank bands shipped in data/scores.json) ----
  // Every helper null-guards: with an older scores.json (no band fields) the display
  // degrades to exactly the pre-band rendering.
  function bandText(c) {
    return (c && c.rank_p5 != null && c.rank_p95 != null) ? `${c.rank_p5}–${c.rank_p95}` : null;
  }
  function rankLine(c, meta) {
    const b = bandText(c);
    return `rank ${c.rank}${b ? ` <span class="rank-band-inline">(90% band ${b})</span>` : ""} of ${meta.n_scored} scored`;
  }
  function confChip(c) {
    if (!c || !c.low_confidence) return "";
    const total = c.n_domains || 11;
    const have = total - (c.domains_not_scored || 0);
    return ` <span class="conf-low" title="Composite rests on ${have} of ${total} domains; treated as lower-confidence (wider rank band)">low confidence</span>`;
  }
  function tierChip(c) {
    const t = tierOf(c.composite);
    if (!t) return "";
    const borderline = c.tier_stability != null && c.tier_stability < 0.70;
    const title = borderline
      ? ` title="Borderline tier: stayed in this tier in only ${Math.round(c.tier_stability * 100)}% of 10,000 perturbed re-scorings"`
      : "";
    return `<span class="tier tier-${t}${borderline ? " tier-borderline" : ""}"${title}>${TIER_LABEL[t]}</span>`;
  }
  function bandBar(c, meta) {
    if (!bandText(c) || !meta || !meta.n_scored) return "";
    const n = meta.n_scored;
    const pos = r => (n > 1 ? ((r - 1) / (n - 1)) * 100 : 0);
    const left = pos(c.rank_p5);
    const width = Math.max(1.5, pos(c.rank_p95) - left);
    return `<span class="band-bar" title="90% plausible rank band ${c.rank_p5}–${c.rank_p95}; published rank ${c.rank}">` +
      `<span class="band-fill" style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%"></span>` +
      `<span class="band-tick" style="left:${pos(c.rank).toFixed(1)}%"></span></span>`;
  }

  function buildRankings(opts = {}) {
    const searchId = opts.searchId || "rank-search";
    const bodyId = opts.bodyId || "rank-body";
    const countId = opts.countId || "rank-count";
    return loadScores().then(scores => {
      const body = document.getElementById(bodyId);
      if (!body) return scores;
      const scored = scores.countries.filter(c => c.scored).sort((a, b) => a.rank - b.rank);
      const unscored = scores.countries.filter(c => !c.scored).sort((a, b) => a.name.localeCompare(b.name));
      let sortKey = "rank", sortDir = 1, query = "";

      function render() {
        const q = query.trim().toLowerCase();
        let rows = scored.filter(c => !q || c.name.toLowerCase().includes(q) || c.iso3.toLowerCase().includes(q));
        rows.sort((a, b) => {
          let av, bv;
          if (sortKey === "name") { av = a.name; bv = b.name; return av.localeCompare(bv) * sortDir; }
          av = a[sortKey]; bv = b[sortKey];
          return (av - bv) * sortDir;
        });
        // tier section headers only in the default (rank-ascending, unfiltered) view,
        // where tiers are contiguous; under any other sort they would interleave.
        const showTierHeads = !q && sortKey === "rank" && sortDir === 1;
        const NCOL = 9, BAR_MAX = 0.7;
        const pct = (v, max) => Math.max(0, Math.min(100, (v / max) * 100)).toFixed(1);
        const cutLines = TIER_CUT.map(t => `<i style="left:${pct(t, BAR_MAX)}%"></i>`).join("");
        const tierRange = t => t === "high" ? `score ${TIER_CUT[1].toFixed(2)} and above`
          : t === "mid" ? `score ${TIER_CUT[0].toFixed(2)} to ${TIER_CUT[1].toFixed(2)}`
          : `score below ${TIER_CUT[0].toFixed(2)}`;
        const scoreBar = c => `<span class="rv-bar" aria-hidden="true"><span class="rv-fill rv-${tierOf(c.composite)}" style="width:${pct(c.composite, BAR_MAX)}%"></span>${cutLines}</span><span class="rv-num">${fmt(c.composite)}</span>`;
        const reBars = c => `<span class="rv-re" title="Recruitment ${fmt(c.R)}, Exploitation ${fmt(c.E)}"><span><span class="rv-r" style="width:${pct(c.R, 1)}%"></span></span><span><span class="rv-e" style="width:${pct(c.E, 1)}%"></span></span></span>`;
        let html = "";
        let lastTier = null;
        rows.forEach(c => {
          const t = tierOf(c.composite);
          if (showTierHeads && t !== lastTier) {
            lastTier = t;
            html += `<tr class="tier-head"><td colspan="${NCOL}">${TIER_LABEL[t]} tier: ${tierRange(t)}</td></tr>`;
          }
          const total = c.n_domains || 11, have = total - (c.domains_not_scored || 0);
          const range = (c.rank_p5 != null && c.rank_p95 != null) ? `${c.rank_p5} to ${c.rank_p95}` : "&ndash;";
          const stab = c.tier_stability != null ? `${Math.round(c.tier_stability * 100)}%` : "&ndash;";
          html += `
          <tr>
            <td class="num rv-rank">${c.rank}</td>
            <td class="name-cell"><a class="rank-link" href="profiles.html#${c.iso3}">${c.name}</a><span class="iso">${c.iso3}</span>${confChip(c)}</td>
            <td>${tierChip(c)}</td>
            <td class="rv-score">${scoreBar(c)}</td>
            <td class="rv-det">${reBars(c)}</td>
            <td class="rv-det num">${fmt(c.R)} / ${fmt(c.E)}</td>
            <td class="rv-det num">${range}</td>
            <td class="rv-det num">${stab}</td>
            <td class="rv-det num">${have} of ${total}</td>
          </tr>`;
        });
        // append unscored block only when not searching, or when the query matches one
        if (!q || unscored.some(c => c.name.toLowerCase().includes(q) || c.iso3.toLowerCase().includes(q))) {
          const uShown = unscored.filter(c => !q || c.name.toLowerCase().includes(q) || c.iso3.toLowerCase().includes(q));
          if (uShown.length) {
            html += `<tr class="sep-row"><td colspan="${NCOL}">Not scored: data too thin for a fair comparison (${unscored.length} countries)</td></tr>`;
            html += uShown.map(c => `
              <tr class="unscored-row">
                <td class="num rv-rank">&ndash;</td>
                <td class="name-cell">${c.name}<span class="iso">${c.iso3}</span></td>
                <td><span class="tier tier-none">Not scored</span></td>
                <td class="rv-score"><span class="rv-nodata">&ndash; no data</span></td>
                <td class="rv-det rv-nodata">no data</td><td class="rv-det rv-nodata">no data</td>
                <td class="rv-det num">&ndash;</td><td class="rv-det num">&ndash;</td><td class="rv-det num">&ndash;</td>
              </tr>`).join("");
          }
        }
        body.innerHTML = html;
        const cnt = document.getElementById(countId);
        if (cnt) cnt.textContent = q ? `${rows.length} of ${scored.length} scored countries` : `${scored.length} scored countries`;
      }

      const search = document.getElementById(searchId);
      if (search) search.addEventListener("input", e => { query = e.target.value; render(); });
      // Sortable heads: reachable by Tab, sorted by click, Enter or Space; aria-sort mirrors the state.
      const heads = Array.from(document.querySelectorAll("[data-sort]"));
      const syncAria = () => heads.forEach(x => {
        const a = x.getAttribute("data-active");
        x.setAttribute("aria-sort", a === "asc" ? "ascending" : a === "desc" ? "descending" : "none");
      });
      heads.forEach(th => {
        th.setAttribute("tabindex", "0");
        const sortBy = () => {
          const k = th.getAttribute("data-sort");
          if (sortKey === k) sortDir *= -1; else { sortKey = k; sortDir = (k === "name" || k === "rank") ? 1 : -1; }
          heads.forEach(x => x.removeAttribute("data-active"));
          th.setAttribute("data-active", sortDir > 0 ? "asc" : "desc");
          syncAria();
          render();
        };
        th.addEventListener("click", sortBy);
        th.addEventListener("keydown", e => {
          if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") { e.preventDefault(); sortBy(); }
        });
      });
      // "Show details" switch (fewer columns by default)
      const sw = document.getElementById("rank-details");
      const tbl = body.closest("table");
      if (sw && tbl) sw.addEventListener("click", () => {
        const on = sw.getAttribute("aria-checked") !== "true";
        sw.setAttribute("aria-checked", String(on));
        tbl.classList.toggle("rv-show", on);
      });
      const bw = scores.meta && scores.meta.uncertainty && scores.meta.uncertainty.median_band_width;
      if (bw != null) document.querySelectorAll("[data-rank-bandwidth]").forEach(el => { el.textContent = Math.round(bw); });
      syncAria();
      render();
      return scores;
    });
  }

  // ================= SIMULATION ENGINE =================
  // A REAL recompute of the published model from the shipped data. Every country's score is
  // recomputed from its real R and E (data/scores.json) under the operator/weights the reader picks;
  // ranks are recomputed across the whole field; the map, the readout, and the leaderboard re-render
  // live. Nothing is invented: the DEFAULT is the exact published formula — an equal-weight
  // geometric mean of R and E — which reproduces data/scores.json to within rounding (verified).
  //
  // What the reader can vary:
  //   1. The R-vs-E weight (a single slider; 0.5/0.5 is the published equal weight).
  //   2. The combining operator: weighted GEOMETRIC mean (published, soft-conjunctive) vs weighted
  //      ARITHMETIC mean (fully compensatory) — the two ends the scoring rules describe.
  //   3. A governance what-if toggle, grounded in the published discriminant result on the
  //      displayed build (composite-vs-governance R^2 = 0.628; docs/validation/): it shrinks the
  //      across-country SPREAD of the composite by sqrt(1 - R^2) ~ 0.61, leaving the
  //      forced-labor-specific residual. This is a labelled reweighting of the shipped composite,
  //      not a re-run of the upstream pipeline, and the UI says so.
  const SIM = {
    GOV_R2: 0.628,
    state: { country: null, wE: 0.5, operator: "geometric", govStrip: false, domainOverrides: {} },
    scores: null, domains: null, _reshade: null,
  };

  // Effective R/E for the focus country given any per-domain overrides. R is the mean of the
  // country's scored Recruitment domains and E the mean of its Exploitation domains — verified
  // to reproduce the shipped R/E exactly, so moving a domain is a faithful recompute, not a proxy.
  function simFocusRE() {
    const d = SIM.domains && SIM.domains[SIM.state.country];
    if (!d) return null;
    const ov = SIM.state.domainOverrides || {};
    const phaseMean = ph => {
      let s = 0, n = 0;
      Object.keys(d).forEach(k => {
        const dd = d[k];
        if (dd.phase === ph && dd.scored === true && dd.score != null) {
          s += (ov[k] != null ? ov[k] : dd.score); n++;
        }
      });
      return n ? s / n : null;
    };
    return { R: phaseMean("Recruitment"), E: phaseMean("Exploitation") };
  }

  function simCombine(R, E, st) {
    if (R == null || E == null) return null;
    const wE = st.wE, wR = 1 - wE;
    if (st.operator === "arithmetic") return wR * R + wE * E;
    return Math.pow(Math.max(1e-6, R), wR) * Math.pow(Math.max(1e-6, E), wE); // weighted geometric mean
  }

  // Recompute the whole field -> [{iso3,name,R,E,base,sim,rank}] sorted by sim desc, with new ranks.
  function simRecomputeField(scores, st, focusRE) {
    let rows = scores.countries.filter(c => c.scored).map(c => {
      let R = c.R, E = c.E;
      if (focusRE && c.iso3 === st.country && focusRE.R != null && focusRE.E != null) { R = focusRE.R; E = focusRE.E; }
      return { iso3: c.iso3, name: c.name, R, E, base: c.composite, sim: simCombine(R, E, st) };
    });
    if (st.govStrip) {
      // Remove the governance-attributable share of the across-country variance: residualize about
      // the field mean and rescale the residual by sqrt(1 - R^2). This is the textbook
      // "variance not explained by X" transform, applied to the published composite.
      const vals = rows.map(r => r.sim).filter(v => v != null);
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const keep = Math.sqrt(1 - SIM.GOV_R2);
      rows.forEach(r => { if (r.sim != null) r.sim = Math.max(0, mean + (r.sim - mean) * keep); });
    }
    rows.sort((a, b) => b.sim - a.sim);
    rows.forEach((r, i) => { r.rank = i + 1; });
    return rows;
  }

  function simRender() {
    syncRanges();
    const scores = SIM.scores, st = SIM.state;
    if (!scores) return;
    const focusRE = simFocusRE();
    const field = simRecomputeField(scores, st, focusRE);
    const byIso = {}; field.forEach(r => { byIso[r.iso3] = r; });
    const $ = id => document.getElementById(id);

    const me = byIso[st.country];
    if (me) {
      const pub = scores.countries.find(c => c.iso3 === me.iso3);
      const baseRank = pub.rank;
      const pubBand = bandText(pub);
      const set = (id, v) => { if ($(id)) $(id).textContent = v; };
      set("sim-name", me.name); set("sim-iso", me.iso3);
      set("sim-base", fmt(me.base)); set("sim-sim", fmt(me.sim));
      set("sim-R", fmt(me.R)); set("sim-E", fmt(me.E));
      set("sim-R-top", fmt(me.R)); set("sim-E-top", fmt(me.E));
      // published side carries its 90% band; the simulated side deliberately does NOT
      // (the bands quantify measurement uncertainty of the published inputs only)
      set("sim-rank", `${me.rank}`);
      set("sim-rank-base", `${baseRank}${pubBand ? ` (band ${pubBand})` : ""}`);
      const d = me.sim - me.base, de = $("sim-delta");
      if (de) {
        const cls = d > 0.005 ? "up" : d < -0.005 ? "down" : "flat";
        de.className = "sim-arrow " + cls;
        de.textContent = `${d > 0.005 ? "▲" : d < -0.005 ? "▼" : "·"} ${Math.abs(d).toFixed(3)} vs published`;
      }
      const te = $("sim-tier");
      if (te) { const t = tierOf(me.sim); te.className = "tier tier-" + t; te.textContent = { high: "Higher", mid: "Middle", low: "Lower" }[t] + " tier"; }
      // component bars
      // (2026.11.26, item 23) the raised fill sits 2px inside the well, so it spans (track - 4px) * v
      // and its end lands exactly on the value
      const setBar = (id, v) => { const el = $(id); if (el) el.style.width = `calc((100% - 4px) * ${Math.max(0, Math.min(1, v || 0)).toFixed(4)})`; };
      setBar("sim-bar-R", me.R); setBar("sim-bar-E", me.E); setBar("sim-bar-sim", me.sim);
      { const sv = $("sim-bar-sim-v"); if (sv) sv.textContent = fmt(me.sim); }
      // full-field position strip: where the focus country lands among ALL scored countries,
      // published vs. now, on a fixed 0..0.8 axis so the marks stay stable while you drag.
      const strip = $("sim-strip");
      if (strip) {
        const px = v => Math.max(0, Math.min(100, (v / 0.8) * 100)).toFixed(1);
        const ticks = field.map(r => `<span class="strip-tick" style="left:${px(r.sim)}%"></span>`).join("");
        strip.innerHTML =
          `<div class="strip-track">${ticks}` +
          `<span class="strip-mk strip-base" style="left:${px(me.base)}%"></span>` +
          `<span class="strip-mk strip-sim" style="left:${px(me.sim)}%"></span></div>` +
          `<p class="strip-cap"><span>lower risk</span><span class="strip-now"><b>${me.name}</b> &middot; published ${fmt(me.base)} (rank ${baseRank}${pubBand ? `, band ${pubBand}` : ""}) &rarr; now <b>${fmt(me.sim)}</b> (simulated rank ${me.rank} of ${field.length})</span><span>higher</span></p>`;
      }
    }
    // formula echo
    const fe = $("sim-formula");
    if (fe) {
      const wE = st.wE.toFixed(2), wR = (1 - st.wE).toFixed(2);
      const op = st.operator === "geometric"
        ? `R<sup>${wR}</sup> &middot; E<sup>${wE}</sup> &nbsp;<span class="muted">(weighted geometric mean, the published operator)</span>`
        : `${wR}&middot;R + ${wE}&middot;E &nbsp;<span class="muted">(weighted arithmetic mean, fully compensatory)</span>`;
      fe.innerHTML = `score = ${op}${st.govStrip ? `<br>then shrink the across-country spread by &radic;(1&minus;${SIM.GOV_R2}) &asymp; ${Math.sqrt(1 - SIM.GOV_R2).toFixed(2)} to leave the non-governance residual` : ""}`;
    }
    // weight label
    const wl = $("sim-weight-label");
    if (wl) wl.innerHTML = `Weight: vulnerability&nbsp;(R) <strong>${Math.round((1 - st.wE) * 100)}%</strong> &middot; exploitation&nbsp;(E) <strong>${Math.round(st.wE * 100)}%</strong>`;
    // leaderboard top 12
    const lb = $("sim-board");
    if (lb) {
      const rowHtml = r => {
        const baseR = scores.countries.find(c => c.iso3 === r.iso3).rank;
        const dr = baseR - r.rank;
        const drTxt = dr === 0 ? `<span class="flat">&ndash;</span>` : dr > 0 ? `<span class="up">&uarr;${dr}</span>` : `<span class="down">&darr;${-dr}</span>`;
        const hi = r.iso3 === st.country ? ' class="sim-me"' : "";
        return `<tr${hi}><td class="num rank-cell">${String(r.rank).padStart(2, "0")}</td><td class="name-cell">${r.name} <span class="iso">${r.iso3}</span></td><td class="num">${fmt(r.sim)}</td><td class="num soft">${fmt(r.base)}</td><td class="num">${drTxt}</td></tr>`;
      };
      let html = field.slice(0, 12).map(rowHtml).join("");
      const meRow = byIso[st.country];
      if (meRow && meRow.rank > 12) html += `<tr class="sim-gap"><td colspan="5">&middot;&middot;&middot;</td></tr>` + rowHtml(meRow);
      lb.innerHTML = html;
    }
    if (SIM._reshade) SIM._reshade(byIso);
  }

  // Per-country domain what-if: a compact slider for each scored Recruitment/Exploitation domain
  // of the focus country. Moving one writes an override; the focus country's R/E are recomputed as
  // its domain means and the whole field re-ranks. Monetization domains are excluded (not in score).
  function simBuildDomainSliders() {
    const mount = document.getElementById("sim-domains");
    if (!mount) return;
    const d = SIM.domains && SIM.domains[SIM.state.country];
    if (!d) { mount.innerHTML = ""; return; }
    const groups = [["Recruitment", "Recruitment domains &rarr; R"], ["Exploitation", "Exploitation domains &rarr; E"]];
    let html = "";
    groups.forEach(([ph, head]) => {
      const keys = Object.keys(d).filter(k => d[k].phase === ph)
        .sort((a, b) => ((d[b].score != null ? d[b].score : -1) - (d[a].score != null ? d[a].score : -1)));
      if (!keys.length) return;
      html += `<div class="sim-dom-group"><p class="sim-dom-head-lbl">${head}</p>`;
      keys.forEach(k => {
        const dd = d[k];
        if (dd.scored !== true || dd.score == null) {
          html += `<div class="sim-dom sim-dom-na"><div class="sim-dom-top"><span>${dd.label}</span><span class="sim-dom-val">not scored</span></div></div>`;
          return;
        }
        const v = Math.max(0, Math.min(1, dd.score));
        html += `<div class="sim-dom"><div class="sim-dom-top"><span>${dd.label}</span><span class="sim-dom-val" id="domv-${k}">${fmt(v)}</span></div>` +
          `<input type="range" min="0" max="1" step="0.01" value="${v}" data-dom="${k}" data-base="${v}" aria-label="${dd.label} score for ${SIM.state.country}"></div>`;
      });
      html += `</div>`;
    });
    mount.innerHTML = html;
    mount.querySelectorAll("input[data-dom]").forEach(inp => {
      inp.addEventListener("input", () => {
        const k = inp.getAttribute("data-dom"), v = Number(inp.value), base = Number(inp.getAttribute("data-base"));
        if (Math.abs(v - base) < 0.005) delete SIM.state.domainOverrides[k];
        else SIM.state.domainOverrides[k] = v;
        const lab = document.getElementById("domv-" + k);
        if (lab) lab.innerHTML = Math.abs(v - base) < 0.005 ? fmt(v) : `${fmt(v)} <span class="sim-dom-was">(was ${fmt(base)})</span>`;
        simRender();
        simRadar(document.getElementById("sim-radar"));
      });
    });
  }

  // Draggable what-if radar for the simulation page. Shows the focus country's domains using
  // current overrides; dragging a Recruitment/Exploitation point along its spoke sets that domain's
  // override and recomputes the whole field live, in sync with the sliders. Monetization points are
  // static (the lens is not in the score). Built fresh on each country change / slider input.
  function simRadar(mountEl) {
    if (!mountEl) return;
    const recDoms = SIM.domains && SIM.domains[SIM.state.country];
    if (!recDoms) { mountEl.innerHTML = ""; return; }
    const order = [];
    PHASE_ORDER.forEach(ph => Object.keys(recDoms).forEach(slug => {
      if (recDoms[slug].phase === ph) order.push(Object.assign({ slug }, recDoms[slug]));
    }));
    const N = order.length;
    if (!N) { mountEl.innerHTML = ""; return; }
    if (!order.some(d => d.scored === true && d.score != null)) {
      mountEl.innerHTML = `<h3>Domain shape: what is strongest here</h3>${NO_SURFACE("surface", "st-radar")}`;
      return;
    }
    const W = 600, H = 470, cx = 300, cy = 235, R = 150;
    const ang = i => (-90 + i * 360 / N) * Math.PI / 180;
    const pt = (i, rad) => [cx + Math.cos(ang(i)) * rad, cy + Math.sin(ang(i)) * rad];
    const f1 = n => n.toFixed(1);
    const ov = SIM.state.domainOverrides;
    const isScored = d => d.scored === true && d.score != null;
    const isLens = d => d.phase === "Monetization";
    const valOf = d => { if (!isScored(d)) return null; const v = ov[d.slug] != null ? ov[d.slug] : d.score; return Math.max(0, Math.min(1, v)); };
    const scoreIdx = order.map((d, i) => !isLens(d) ? i : -1).filter(i => i >= 0);
    const polyPoints = () => scoreIdx.map(i => { const v = valOf(order[i]); return pt(i, (v == null ? 0 : v) * R).map(f1).join(","); }).join(" ");
    const curColor = () => { const fr = simFocusRE(); const c = (fr && fr.R != null && fr.E != null) ? simCombine(fr.R, fr.E, SIM.state) : 0.4; return rampColor(c, 1.0); };

    let g = "";
    [0.25, 0.5, 0.75, 1].forEach(rr => { g += `<polygon class="radar-ring" fill="none" stroke="#e2dccd" points="${order.map((_, i) => pt(i, rr * R).map(f1).join(",")).join(" ")}"></polygon>`; });
    order.forEach((d, i) => {
      const lens = isLens(d);
      const [ex, ey] = pt(i, R);
      g += `<line class="radar-spoke${lens ? " radar-spoke-lens" : ""}" stroke="#e2dccd" x1="${cx}" y1="${cy}" x2="${f1(ex)}" y2="${f1(ey)}"></line>`;
      const [lx, ly] = pt(i, R + 13);
      const cosA = Math.cos(ang(i));
      const anchor = Math.abs(cosA) < 0.34 ? "middle" : (cosA > 0 ? "start" : "end");
      const words = d.label.split(" ");
      let lines = [d.label];
      if (d.label.length > 15 && words.length > 1) {
        let b = 1, bd = 1e9;
        for (let k = 1; k < words.length; k++) { const diff = Math.abs(words.slice(0, k).join(" ").length - words.slice(k).join(" ").length); if (diff < bd) { bd = diff; b = k; } }
        lines = [words.slice(0, b).join(" "), words.slice(b).join(" ")];
      }
      const LH = 10, first = -((lines.length - 1) / 2) * LH;
      const tsp = lines.map((ln, k) => `<tspan x="${f1(lx)}" dy="${k === 0 ? first : LH}">${ln}</tspan>`).join("");
      const has = GLOSSARY[d.slug];
      g += `<text class="radar-axis${lens ? " radar-axis-lens" : ""}${has ? " has-gloss" : ""}"${has ? ` data-gloss="${d.slug}" role="button" tabindex="0"` : ""} x="${f1(lx)}" y="${f1(ly)}" text-anchor="${anchor}" dominant-baseline="middle">${tsp}</text>`;
    });
    const col0 = curColor();
    g += `<polygon class="radar-area sim-radar-area" points="${polyPoints()}" style="fill:${col0};fill-opacity:0.32;stroke:${col0};stroke-width:1.5"></polygon>`;
    order.forEach((d, i) => {
      const v = valOf(d);
      const [vx, vy] = pt(i, (v == null ? 0 : v) * R);
      if (!isScored(d)) g += `<circle class="radar-dot radar-dot-na" fill="#f4efe5" stroke="#a89f8d" stroke-width="1" cx="${cx}" cy="${cy}" r="3.1"><title>${d.label}: not scored</title></circle>`;
      else if (isLens(d)) g += `<circle class="radar-dot radar-dot-lens" fill="#f4efe5" stroke="#1a1814" stroke-width="1.2" cx="${f1(vx)}" cy="${f1(vy)}" r="3.1"><title>${d.label}: ${fmt(v)} (lens, not in score)</title></circle>`;
      else g += `<circle class="sim-rh" data-i="${i}" data-slug="${d.slug}" cx="${f1(vx)}" cy="${f1(vy)}" r="6.5" fill="#1a1814" stroke="#fff" stroke-width="1.5"><title>${d.label}: ${fmt(v)} (drag to change)</title></circle>`;
    });
    g += `<text class="radar-scale" x="${cx + 3}" y="${f1(cy - 0.5 * R)}">0.5</text><text class="radar-scale" x="${cx + 3}" y="${f1(cy - R + 3)}">1.0</text>`;
    mountEl.innerHTML = `<div class="radar-wrap sim-radar-wrap"><svg viewBox="0 0 ${W} ${H}" class="radar-svg" role="img" aria-label="Draggable radar of the focus country's domains">${g}</svg></div><p class="muted sim-radar-cap"><small>Drag any solid point to change that domain. R, E, the score, the rank and the map move with you. The two italic points are the Monetization lens (not in the score).</small></p>`;

    // ---- dragging (pointer events: mouse + touch) ----
    const svg = mountEl.querySelector("svg");
    const area = svg.querySelector(".sim-radar-area");
    let dragging = null, raf = 0;
    const toVal = (i, clientX, clientY) => {
      const r = svg.getBoundingClientRect();
      const sx = (clientX - r.left) * (W / r.width), sy = (clientY - r.top) * (H / r.height);
      const a = ang(i);
      let rad = (sx - cx) * Math.cos(a) + (sy - cy) * Math.sin(a);
      return Math.max(0, Math.min(R, rad)) / R;
    };
    const onMove = ev => {
      if (!dragging) return;
      ev.preventDefault();
      const v = toVal(dragging.i, ev.clientX, ev.clientY);
      ov[dragging.slug] = v;
      const [x, y] = pt(dragging.i, v * R);
      dragging.dot.setAttribute("cx", f1(x)); dragging.dot.setAttribute("cy", f1(y));
      area.setAttribute("points", polyPoints());
      const c = curColor(); area.style.fill = c; area.style.stroke = c;
      const sl = document.querySelector(`#sim-domains input[data-dom="${dragging.slug}"]`);
      if (sl) { sl.value = v; const lab = document.getElementById("domv-" + dragging.slug); const base = Number(sl.getAttribute("data-base")); if (lab) lab.innerHTML = Math.abs(v - base) < 0.005 ? fmt(v) : `${fmt(v)} <span class="sim-dom-was">(was ${fmt(base)})</span>`; }
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; simRender(); });
    };
    const onUp = () => {
      if (!dragging) return;
      window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", onUp);
      const slug = dragging.slug; dragging = null;
      const d = recDoms[slug]; if (d && Math.abs((ov[slug] != null ? ov[slug] : d.score) - d.score) < 0.005) delete ov[slug];
      simRender();
    };
    svg.querySelectorAll(".sim-rh").forEach(dot => {
      dot.addEventListener("pointerdown", ev => {
        ev.preventDefault();
        dragging = { i: Number(dot.getAttribute("data-i")), slug: dot.getAttribute("data-slug"), dot };
        window.addEventListener("pointermove", onMove); window.addEventListener("pointerup", onUp);
      });
    });
  }

  function simBindControls(scores) {
    const st = SIM.state; SIM.scores = scores;
    const $ = id => document.getElementById(id);
    const sel = $("sim-country");
    if (sel) {
      const list = scores.countries.filter(c => c.scored).sort((a, b) => a.name.localeCompare(b.name));
      sel.innerHTML = list.map(c => `<option value="${c.iso3}">${c.name}</option>`).join("");
      const init = (location.hash || "").replace("#", "").toUpperCase();
      st.country = (init && scores.countries.some(c => c.iso3 === init && c.scored)) ? init : list[0].iso3;
      sel.value = st.country;
      sel.addEventListener("change", () => { st.country = sel.value; st.domainOverrides = {}; history.replaceState(null, "", "#" + sel.value); simBuildDomainSliders(); simRadar(document.getElementById("sim-radar")); simRender(); });
    }
    const ws = $("sim-weight");
    if (ws) { ws.value = 50; ws.addEventListener("input", () => { st.wE = Number(ws.value) / 100; simRender(); }); }
    document.querySelectorAll("[data-sim-op]").forEach(btn => btn.addEventListener("click", () => {
      st.operator = btn.getAttribute("data-sim-op");
      document.querySelectorAll("[data-sim-op]").forEach(b => b.setAttribute("aria-pressed", b === btn ? "true" : "false"));
      simRender();
    }));
    const gov = $("sim-gov");
    if (gov) gov.addEventListener("change", () => { st.govStrip = gov.checked; simRender(); });
    const rst = $("sim-reset");
    if (rst) rst.addEventListener("click", () => {
      st.wE = 0.5; st.operator = "geometric"; st.govStrip = false; st.domainOverrides = {};
      if (ws) ws.value = 50; if (gov) gov.checked = false;
      document.querySelectorAll("[data-sim-op]").forEach(b => b.setAttribute("aria-pressed", b.getAttribute("data-sim-op") === "geometric" ? "true" : "false"));
      simBuildDomainSliders();
      simRadar(document.getElementById("sim-radar"));
      simRender();
    });
  }

  // Simulation-aware map: same geometry/aliasing as compositeMap, plus a reshade(byIso) hook.
  function simMap(elId, onReady) {
    const el = document.getElementById(elId);
    if (!el || typeof L === "undefined") { if (onReady) onReady({}); return; }
    const map = L.map(elId, {
      scrollWheelZoom: false, doubleClickZoom: true,
      minZoom: 0, zoomSnap: 0, maxZoom: 6,
      crs: eeCRS(), maxBounds: eeBounds(-60, 85), maxBoundsViscosity: 1.0,
    });
    eeFit(map, -60, 85);
    // Equal Earth vector basemap (light), matching the composite map.
    equalEarthBase(map, "light");
    const tip = makeTip(el);
    Promise.all([
      loadScores(),
      fetch("https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json").then(r => r.json()),
    ]).then(([scores, atlas]) => {
      const byName = {}; scores.countries.forEach(c => { byName[c.name.toLowerCase()] = c; });
      const geo = splitAntimeridian(topojson.feature(atlas, atlas.objects.countries));
      const recFor = f => {
        const nm = (f.properties && f.properties.name || "").toLowerCase();
        return byName[nm] || (ATLAS_ALIAS[nm] ? byName[ATLAS_ALIAS[nm]] : null);
      };
      let simByIso = {};
      const layer = L.geoJSON(geo, {
        style: f => {
          const rec = recFor(f);
          const v = rec && rec.scored ? (simByIso[rec.iso3] ? simByIso[rec.iso3].sim : rec.composite) : null;
          return { color: "#888", weight: 0.4, fillColor: rampColor(v, 1.0), fillOpacity: v == null ? 0.0 : 0.88 };
        },
        onEachFeature: (f, lyr) => {
          const rec = recFor(f);
          lyr.on("mousemove", e => {
            let html;
            if (rec && rec.scored) {
              const s = simByIso[rec.iso3];
              html = `<b>${displayName(rec.name)}</b><br>Simulated <span class="v">${fmt(s ? s.sim : rec.composite)}</span> &middot; published <span class="v">${fmt(rec.composite)}</span><br>Rank ${s ? s.rank : rec.rank}`;
            } else html = `<b>${displayName(f.properties.name)}</b><br><span class="muted">Not scored</span>`;
            tip.show(html, e.originalEvent.clientX, e.originalEvent.clientY);
            lyr.setStyle({ weight: 1.2, color: "#1a1814" }); lyr.bringToFront();
          });
          lyr.on("mouseout", () => { tip.hide(); layer.resetStyle(lyr); });
        },
      }).addTo(map);
      SIM._reshade = byIso => { simByIso = byIso || {}; layer.setStyle(layer.options.style); };
      if (onReady) onReady({ scores });
    }).catch(err => { el.innerHTML = `<div class="slot-empty"><h3>Map could not load</h3><p>${err}</p></div>`; if (onReady) onReady({}); });
  }

  // Public entry: wire the whole simulation page (map + controls + readout + leaderboard).
  function initSimulation(mapElId) {
    Promise.all([loadScores(), loadDomains()]).then(([scores, domains]) => {
      SIM.domains = domains;
      simMap(mapElId, () => { simBindControls(scores); simBuildDomainSliders(); simRadar(document.getElementById("sim-radar")); simRender(); });
    });
  }
  // Backward-compatible alias: an older/simpler simulate.html may call buildSimulator(); route it
  // to the same engine so nothing breaks. If a map element exists it is wired too.
  function buildSimulator() {
    return Promise.all([loadScores(), loadDomains()]).then(([scores, domains]) => {
      SIM.domains = domains;
      if (document.getElementById("sim-map")) { simMap("sim-map", () => { simBindControls(scores); simBuildDomainSliders(); simRadar(document.getElementById("sim-radar")); simRender(); }); }
      else { simBindControls(scores); simBuildDomainSliders(); simRadar(document.getElementById("sim-radar")); simRender(); }
      return scores;
    });
  }

  // ================= POINTS OF INTERVENTION (per-country read) =================
  // Honest framing: this reads a country's REAL R and E (data/scores.json) and reports WHERE
  // structural risk concentrates — which side (vulnerability vs. unchecked exploitation) carries
  // the score, and therefore which family of levers is most structurally relevant. It does NOT
  // predict the effect of any intervention; it locates candidate intervention points.
  function buildInterventionReadout(selectId, mountId) {
    // loads scores (R/E/composite) AND domains.json, so the per-country card can show the
    // two Monetization-lens scores (concealment, cash retention) as a disruptor read.
    return Promise.all([loadScores(), loadDomains()]).then(([scores, domains]) => {
      const sel = document.getElementById(selectId);
      const mount = document.getElementById(mountId);
      if (!sel || !mount) return scores;
      const scored = scores.countries.filter(c => c.scored).sort((a, b) => a.name.localeCompare(b.name));
      sel.innerHTML = `<option value="">Select a country…</option>` +
        scored.map(c => `<option value="${c.iso3}">${c.name}</option>`).join("");

      // ---- Monetization (Disruptor) lens: per-country read + global highlight ----
      const MON_A = "domain-a-transnational-concealment", MON_B = "domain-b-cash-informal-retention";
      const monScore = (iso, slug) => {
        const d = domains[iso] && domains[iso][slug];
        return (d && d.scored && d.score != null) ? d.score : null;
      };
      const pct = v => Math.min(100, Math.max(0, (v || 0) * 100)).toFixed(0);
      function disruptorBlock(rec) {
        const cz = monScore(rec.iso3, MON_A), cr = monScore(rec.iso3, MON_B);
        if (cz == null && cr == null) return "";
        const bar = (lbl, v) => v == null
          ? `<div class="iv-dz-row iv-dz-na"><span class="iv-dz-lbl">${lbl}</span><span class="iv-dz-track"></span><span class="iv-dz-val">not scored</span></div>`
          : `<div class="iv-dz-row"><span class="iv-dz-lbl">${lbl}</span><span class="iv-dz-track"><span class="iv-dz-fill" style="width:${pct(v)}%"></span></span><span class="iv-dz-val">${fmt(v)}</span></div>`;
        const hi = 0.66, lo = 0.45;
        let read;
        if (cz != null && cr != null) {
          if (cz >= hi && cr >= hi) read = "Both financial levers are strong here: proceeds can be moved across borders and kept off the books, so beneficial-ownership transparency, follow-the-money enforcement, and financial inclusion all have the most to act on.";
          else if (cz - cr > 0.12) read = "The cross-border concealment lever is the stronger of the two here; beneficial-ownership transparency and follow-the-money enforcement are where disruption has the most to act on.";
          else if (cr - cz > 0.12) read = "The cash and informal-retention lever is the stronger of the two here; financial inclusion and informal-sector formalization are where disruption has the most to act on.";
          else if (cz < lo && cr < lo) read = "Neither financial lever stands out: by these measures, proceeds are comparatively harder to monetize through cross-border concealment or cash retention.";
          else read = "Both financial levers register at a moderate level here; concealment and cash retention each offer a partial point of disruption.";
        } else if (cz != null) {
          read = `Only the cross-border concealment lens is scored for ${rec.name}. ` + (cz >= hi ? "It reads high: proceeds are comparatively easy to move and hide, so beneficial-ownership transparency and follow-the-money enforcement have the most to act on." : "It reads moderate by this measure.");
        } else {
          read = `Only the cash and informal-retention lens is scored for ${rec.name}. ` + (cr >= hi ? "It reads high: proceeds can readily stay off the books, so financial inclusion and informal-sector formalization have the most to act on." : "It reads moderate by this measure.");
        }
        return `
            <div class="iv-disruptor-read">
              <span class="role role-def">Disruptor lens</span>
              <h4>Where the financial levers are strongest</h4>
              <div class="iv-dz">
                ${bar("Transnational concealment", cz)}
                ${bar("Cash &amp; informal retention", cr)}
              </div>
              <p style="margin:8px 0 0">${read}</p>
              <p class="muted" style="margin:6px 0 0"><small>Monetization-lens scores (0&ndash;1): where proceeds are easiest to hide and retain. They mark disruption points and are deliberately excluded from the published risk score. See the <a href="#iv-monetization">Disruptor levers</a> below.</small></p>
            </div>`;
      }

      // global highlight: where the two financial levers are strongest together
      const topMount = document.getElementById("iv-disruptor-top");
      if (topMount) {
        const rows = scores.countries
          .map(c => ({ iso: c.iso3, name: c.name, cz: monScore(c.iso3, MON_A), cr: monScore(c.iso3, MON_B) }))
          .filter(r => r.cz != null && r.cr != null)
          .map(r => Object.assign(r, { mean: (r.cz + r.cr) / 2 }))
          .sort((a, b) => b.mean - a.mean);
        const top = rows.slice(0, 6);
        topMount.innerHTML = `
          <h4>Where these levers bite hardest</h4>
          <p class="muted" style="margin:0 0 8px"><small>The countries where the two financial levers are strongest together (the mean of the two lens scores), among the ${rows.length} scored on both. A high reading means proceeds are comparatively easy to move, hide, and retain, so the disruptor levers above have the most to act on. Read as a separate lens; it does not enter the risk score.</small></p>
          <ol class="iv-dz-rank">
            ${top.map(r => `<li><a href="${pageHref("profiles.html")}#${r.iso}">${r.name}</a><span class="iv-dz-cmp">concealment ${fmt(r.cz)} &middot; cash ${fmt(r.cr)}</span><span class="iv-dz-mean">${fmt(r.mean)}</span></li>`).join("")}
          </ol>`;
      }

      function render(rec) {
        if (!rec) { mount.innerHTML = ""; return; }
        const tier = tierOf(rec.composite);
        const tierLbl = { high: "Higher", mid: "Middle", low: "Lower" }[tier];
        // which side carries the score -> which lever family is most structurally relevant
        const gap = (rec.E || 0) - (rec.R || 0);
        let where, focus, focusClass;
        if (gap > 0.06) {
          where = `In ${rec.name}, the score is carried more by the <strong>conditions that let exploitation run unchecked (E&nbsp;=&nbsp;${fmt(rec.E)})</strong> than by vulnerability to recruitment (R&nbsp;=&nbsp;${fmt(rec.R)}).`;
          focus = "Enforcement, sectoral oversight, and exit-route levers (the Exploitation phase) are the most structurally relevant places to look first.";
          focusClass = "role-driver";
        } else if (gap < -0.06) {
          where = `In ${rec.name}, the score is carried more by <strong>vulnerability to recruitment (R&nbsp;=&nbsp;${fmt(rec.R)})</strong> than by the conditions for unchecked exploitation (E&nbsp;=&nbsp;${fmt(rec.E)}).`;
          focus = "Protection, status, and shock-buffer levers (the Recruitment phase) are the most structurally relevant places to look first.";
          focusClass = "role-driver";
        } else {
          where = `In ${rec.name}, the two sides are <strong>roughly balanced</strong> (R&nbsp;=&nbsp;${fmt(rec.R)}, E&nbsp;=&nbsp;${fmt(rec.E)}).`;
          focus = "Both the recruitment-side and exploitation-side levers are structurally relevant; neither dominates.";
          focusClass = "role-driver";
        }
        mount.innerHTML = `
          <div class="iv-card">
            <div class="iv-lead">
              <span class="iv-priority tier-${tier}">${tierLbl}-tier structural risk</span>
              <h3 style="margin-top:8px">Where this concentrates in ${rec.name}</h3>
              <p style="margin:0">${where}</p>
            </div>
            <div class="iv-where">
              <div class="cell">
                <span class="lbl">Recruitment side (R)</span>
                <b>${fmt(rec.R)}</b>
                <span class="sub">who is made vulnerable: the levers below under <em>Recruitment</em></span>
              </div>
              <div class="cell">
                <span class="lbl">Exploitation side (E)</span>
                <b>${fmt(rec.E)}</b>
                <span class="sub">whether exploitation runs unchecked: the levers below under <em>Exploitation</em></span>
              </div>
            </div>
            <div class="iv-lead" style="border-top:1px solid var(--line)">
              <p style="margin:0 0 6px"><strong>Most structurally relevant levers:</strong> ${focus}</p>
              <p class="muted" style="margin:0"><small>This locates where the structure is most sensitive. It is not a prediction that acting there will reduce real-world forced labor, only that this is where the index says the conditions concentrate. Read it alongside the country&rsquo;s <a href="${pageHref("profiles.html")}#${rec.iso3}">full profile</a>.</small></p>
            </div>
            ${disruptorBlock(rec)}
          </div>`;
      }

      const show = iso => {
        const rec = scores.countries.find(c => c.iso3 === iso);
        if (rec && rec.scored) { sel.value = iso; render(rec); }
      };
      sel.addEventListener("change", () => { if (sel.value) { history.replaceState(null, "", "#" + sel.value); show(sel.value); } });
      window.addEventListener("hashchange", () => {
        const iso = (location.hash || "").replace("#", "").toUpperCase();
        if (iso) show(iso);
      });
      const initial = (location.hash || "").replace("#", "").toUpperCase();
      if (initial) show(initial);
      return scores;
    });
  }

  // ================= EXPLORE — full-bleed "map IS the page" =================
  // A single Leaflet map on the CARTO light_nolabels basemap that switches between five
  // analytical layers, matching the project's reference overlay
  // (experiments/geospatial/flsri-geospatial-overlay.html). The map fills the page: the mouse
  // wheel zooms, drag pans, +/- and the keyboard also work; a single non-repeating world (noWrap). Every layer
  // is built from real data files in data/; nothing is fabricated, and no-data is grey/absent,
  // never zero. Layers:
  //   composite   — country choropleth from data/scores.json over world-atlas geometry
  //   subnational — admin-1 risk surface from data/admin1_risk.topojson (prop "risk")
  //   corridors   — labor-export pressure (remittance dependence) from data/overlay.json
  //   lisa        — admin-1 LISA clusters (HH/LL/HL/LH) from data/lisa_admin1.json joined to
  //                 data/admin1_risk.topojson by properties.id, on a LIGHT base
  const RAMP_HEX = RAMP; // alias for legend builders
  const LISA_COL = { "High-High": "#b2182b", "Low-Low": "#2166ac", "High-Low": "#f4a582", "Low-High": "#92c5de" };

  function exploreMap(elId, opts = {}) {
    const el = document.getElementById(elId);
    if (!el || typeof L === "undefined") return;
    const $ = id => (opts[id] && document.getElementById(opts[id])) || null;
    const legendEl = $("legendEl"), legendNoteEl = $("legendNoteEl"),
          countEl = $("countEl"), hoverEl = $("hoverEl"), auxEl = $("auxEl"),
          pageEl = (opts.pageEl && document.getElementById(opts.pageEl)) || el.closest(".map-page");
    const layersEl = (opts.layersEl && document.getElementById(opts.layersEl)) || null;
    // Phase switch for the country layer: composite (default), Recruitment (R) or Exploitation (E).
    // R and E are the two published halves of the composite (data/scores.json); they are shown on the
    // continuous ramp only. Tier cuts were frozen on the composite, so no tiers are drawn for R or E.
    const phaseEl = $("phaseEl"); // the R/E caveat note was dropped from the map (2026.11.26)
    const PHASE = {
      composite: { label: "Structural risk", short: "Composite" },
      R: { label: "Recruitment (R)", short: "Recruitment" },
      E: { label: "Exploitation (E)", short: "Exploitation" },
    };
    let phase = "composite";

    const map = L.map(elId, {
      // full-page viewer (2026.11.26): the wheel zooms the map; the page itself does not scroll
      scrollWheelZoom: true, wheelPxPerZoomLevel: 50, zoomDelta: 0.5, doubleClickZoom: true, zoomControl: true,
      // zoomSnap stays 0: the default world frame needs a fractional zoom to fit exactly; the wheel
      // sensitivity comes from wheelPxPerZoomLevel (50 px per level; was 90, Leaflet's default is 60)
      minZoom: 0, zoomSnap: 0, maxZoom: 8, worldCopyJump: false,
      crs: eeCRS(), maxBounds: eeBounds(-62, 85), maxBoundsViscosity: 1.0,
    });
    // px of the map covered by the floating overlay cards (wide layouts only: on phones they stack
    // outside the map, so this returns null). "frame": the default view; "iso": an isolated class.
    // Both keep every scored country clear of the title, layer and legend cards.
    function coverInsets(mode) {
      if (!pageEl) return null;
      const m = el.getBoundingClientRect();
      if (!m.width || !m.height) return null;
      const card = sel => {
        const e = pageEl.querySelector(sel);
        if (!e || e.hidden) return null;
        const cs = getComputedStyle(e);
        if (cs.position !== "absolute" || cs.display === "none") return null;
        const r = e.getBoundingClientRect();
        return r.width && r.height && r.right > m.left && r.left < m.right && r.bottom > m.top && r.top < m.bottom ? r : null;
      };
      const T = card(".mo-title"), Ly = card(".mo-layers"), Lg = card(".mo-legend");
      if (!T && !Ly && !Lg) return null;
      const gap = mode === "frame" ? 8 : 12;
      const t = T ? T.bottom - m.top + gap : 16;
      return { l: 16, t, r: Ly ? m.right - Ly.left + gap : 16, b: Lg ? m.bottom - Lg.top + gap : 16 };
    }
    // full-page viewer: size the map to the viewport minus the real header height (it wraps
    // differently at different widths), so the page never scrolls under the wheel
    const syncHead = () => {
      const hd = document.getElementById("site-header");
      if (hd) document.documentElement.style.setProperty("--explore-head", hd.offsetHeight + "px");
      map.invalidateSize();
    };
    syncHead(); window.addEventListener("resize", syncHead);
    // the header is filled in by script and may finish after the map: follow its size
    const hdEl = document.getElementById("site-header");
    if (hdEl && window.ResizeObserver) new ResizeObserver(syncHead).observe(hdEl);
    const reframe = eeFit(map, -62, 85, () => coverInsets("frame"));
    // Equal Earth vector basemap (light).
    equalEarthBase(map, "light");

    // fade the top-left title card while a popup is open, so it never collides with one
    // (auto-pan can't always clear it at min zoom because the map bounds are locked).
    map.on("popupopen", () => { if (pageEl) pageEl.classList.add("popup-open"); });
    map.on("popupclose", () => { if (pageEl) pageEl.classList.remove("popup-open"); });

    // floating hover readout (follows cursor)
    function hover(html, e) {
      if (!hoverEl) return;
      if (!html || el.classList.contains("is-loading")) { hoverEl.hidden = true; return; }   // none under the loading card
      hoverEl.hidden = false; hoverEl.innerHTML = html;
      hoverEl.style.left = "0px"; hoverEl.style.top = "0px";   // measure at its natural width
      const r = el.getBoundingClientRect();
      const w = hoverEl.offsetWidth, h = hoverEl.offsetHeight, cx = e.originalEvent.clientX - r.left, cy = e.originalEvent.clientY - r.top;
      let x = cx + 16, y = cy + 16;
      if (x + w > r.width - 8) x = cx - 16 - w;          // flip left of the cursor
      if (y + h > r.height - 8) y = cy - 16 - h;         // flip above the cursor
      // clamp inside the map (narrow screens: neither side may fit the card)
      x = Math.max(8, Math.min(x, r.width - w - 8));
      y = Math.max(8, Math.min(y, r.height - h - 8));
      // the readout is positioned in its offset parent (the map-page), which on phones also
      // holds the stacked title card above the map: shift by the map's offset inside it
      const op = hoverEl.offsetParent, pr = op ? op.getBoundingClientRect() : r;
      hoverEl.style.left = (x + r.left - pr.left) + "px"; hoverEl.style.top = (y + r.top - pr.top) + "px";
    }
    const setCount = t => { if (countEl) countEl.innerHTML = t || ""; };
    const setAux = t => { if (auxEl) auxEl.innerHTML = t || ""; };
    // top-left card: names the layer on show and says what the map is drawing
    const introH = document.querySelector("#explore-map-page .mo-title h1"), introP = document.querySelector("#explore-map-page .mo-title .mo-sub");
    const setIntro = (h, t) => { if (introH) introH.textContent = h; if (introP) introP.innerHTML = t; };
    // ---- legend-click isolation (2026.11.26) ----
    // Every legend class is a button: clicking it keeps that class at full strength, fades the
    // rest and frames it; clicking it again (or Show all, Esc, a layer or phase switch) restores.
    // Each layer supplies _isoKeyOf(leafletLayer) -> class key, _isoRestyle() and _isoMembers(key).
    let isoKey = null, isoView = null;
    // click-to-browse (2026.11.26): repeated clicks on the same legend entry step through its members
    let browse = null;   // { list: [{name, layers, box}], i, label, countText }
    const isFaded = key => isoKey != null && key !== isoKey;
    const fadeStyle = s => Object.assign({}, s, { fillOpacity: Math.min(s.fillOpacity == null ? 0.2 : s.fillOpacity, 0.1), opacity: 0.25 });
    const isoEl = legendEl ? (() => {
      const p = document.createElement("p");
      p.className = "lg-iso"; p.hidden = true; p.setAttribute("aria-live", "polite");
      legendEl.insertAdjacentElement("afterend", p);
      p.addEventListener("click", e => {
        if (!e.target.closest("button")) return;
        const k = isoKey; clearIso(true);
        const back = legendEl.querySelector(`[data-iso="${k}"]`); if (back) back.focus();   // keep keyboard focus
      });
      return p;
    })() : null;
    function syncIsoUi(label, countText) {
      if (legendEl) legendEl.querySelectorAll("[data-iso]").forEach(b => {
        const on = isoKey != null && b.getAttribute("data-iso") === isoKey;
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      if (legendEl) legendEl.classList.toggle("is-isolating", isoKey != null);
      if (!isoEl) return;
      isoEl.hidden = false;
      isoEl.classList.toggle("is-on", isoKey != null);
      // two fixed rows, so the card never changes size while stepping (2026.11.26)
      const cur = browse && browse.list.length ? browse.list[browse.i] : null;
      if (isoKey == null) {
        isoEl.innerHTML = `<span class="lg-row">Click a legend entry to show that group; click it again for the next.</span><span class="lg-row"></span>`;
      } else {
        const head = `Showing only <b>${label}</b>${countText ? ` (${countText})` : ""}`;
        const step = cur ? `<b class="lg-n">${browse.i + 1} of ${browse.list.length}</b> ${cur.name}` : "";
        isoEl.innerHTML = `<span class="lg-row" title="${head.replace(/<[^>]+>/g, "").replace(/"/g, "&quot;")}">${head}</span>` +
          `<span class="lg-row lg-row2"><span class="lg-step" title="${cur ? cur.name.replace(/"/g, "&quot;") : ""}">${step}</span><button type="button">Show all</button></span>`;
      }
    }
    function clearIso(restoreView) {
      if (isoKey == null) return;
      isoKey = null; browse = null;
      const lyr = current && built[current];
      if (lyr && lyr._isoRestyle) lyr._isoRestyle();
      if (restoreView && isoView) map.setView(isoView.c, isoView.z, { animate: true });
      isoView = null;
      syncIsoUi();
    }
    function isolate(key, label, unit) {
      const lyr = current && built[current];
      if (!lyr || !lyr._isoRestyle) return;
      if (isoKey === key && browse && browse.list.length) {   // same entry again: next member, wrapping
        browse.i = (browse.i + 1) % browse.list.length;
        browseShow(lyr); syncIsoUi(browse.label, browse.countText); return;
      }
      map.closePopup(); hover(null);
      if (isoKey == null) isoView = { c: map.getCenter(), z: map.getZoom() };
      isoKey = key;
      lyr._isoRestyle();
      const members = lyr._isoMembers(key);
      const blist = browseList(members);
      // Frame the class (only when there is no place to step to; otherwise the first place is framed) in the part of the map no overlay card covers. Measured in
      // projected pixels: Leaflet's fitBounds projects only the lat/lng box corners, which in Equal
      // Earth land off the curved edge, and its symmetric padding ignored the cards, so classes
      // were framed under the layer switch or the legend.
      const z0 = map.getZoom(), po = map.getPixelOrigin();
      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      const ext = (x, y) => { bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bx1 = Math.max(bx1, x); by1 = Math.max(by1, y); };
      members.forEach(l => {
        try {
          if (l._pxBounds) { ext(l._pxBounds.min.x + po.x, l._pxBounds.min.y + po.y); ext(l._pxBounds.max.x + po.x, l._pxBounds.max.y + po.y); }
          else if (l.getLatLng) { const q = map.project(l.getLatLng(), z0); ext(q.x, q.y); }
        } catch (_) {}
      });
      const worldW = 2 * EE_XMAX * EE_K * 256 * Math.pow(2, z0);
      const ins = coverInsets("iso") || { l: 16, t: 16, r: 16, b: 16 };
      const sz = map.getSize(), w = sz.x - ins.l - ins.r, h = sz.y - ins.t - ins.b;
      // frame the class unless it already spans most of the world
      if (blist.length) { /* browseShow frames the first place below */ }
      else if (isFinite(bx0) && (bx1 - bx0) < 0.75 * worldW && w > 40 && h > 40) {
        const bw = Math.max(bx1 - bx0, 1), bh = Math.max(by1 - by0, 1);
        const z = Math.max(map.getMinZoom(), Math.min(members.length > 12 ? 4 : 5, z0 + Math.log2(Math.min(w / bw, h / bh))));
        const k = Math.pow(2, z - z0);
        const c = L.point((bx0 + bx1) / 2 * k + (ins.r - ins.l) / 2, (by0 + by1) / 2 * k + (ins.b - ins.t) / 2);
        map.setView(map.unproject(c, z), z, { animate: true });
      } else if (isoView) map.setView(isoView.c, isoView.z, { animate: true });
      const n = members._n != null ? members._n : members.length;
      const countText = members._text || n.toLocaleString() + " " + (n === 1 ? unit.replace(/ies$/, "y").replace(/s$/, "") : unit);
      browse = { list: blist, i: 0, label, countText, members: new Set(members) };
      if (browse.list.length) browseShow(lyr, true);
      syncIsoUi(label, countText);
    }
    // Members grouped into named places (a country can be several polygons), ordered west to east
    // so repeated clicks travel smoothly. Each place frames on its largest piece, so a country with
    // far-flung territories (France, the United States) zooms to its main landmass.
    function memberName(l) {
      if (l._isoName) return l._isoName;
      const p = (l.feature && l.feature.properties) || {};
      if (p.cntry && p.name) return (/^\d+$/.test(String(p.name)) ? "Unnamed region" : p.name) + ", " + displayName(p.cntry);
      return displayName(p.name || p.cntry || "") || "Unnamed place";
    }
    function partBox(l) {
      // pixel box of the largest ring at the current zoom, in absolute (pixel-origin) space
      const po = map.getPixelOrigin(), z = map.getZoom();
      if (l.getLatLng) { const q = map.project(l.getLatLng(), z); return { x0: q.x, y0: q.y, x1: q.x, y1: q.y, pt: true }; }
      let best = null;
      const walk = a => {
        if (!a || !a.length) return;
        if (a[0] && a[0].lat != null) {
          let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
          a.forEach(ll => { const q = map.project(ll, z); x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); });
          const ar = (x1 - x0) * (y1 - y0);
          if (!best || ar > best.ar) best = { x0, y0, x1, y1, ar };
        } else a.forEach(walk);
      };
      try { walk(l.getLatLngs()); } catch (_) {}
      if (!best && l._pxBounds) best = { x0: l._pxBounds.min.x + po.x, y0: l._pxBounds.min.y + po.y, x1: l._pxBounds.max.x + po.x, y1: l._pxBounds.max.y + po.y, ar: 0 };
      return best;
    }
    // Browse steps (2026.11.26, round 2): each step is one GROUP, and only that group is lit.
    //   countries and point layers: one country per step
    //   subnational regions: the class's regions in one country per step
    //   LISA regions: one spatial cluster per step (regions whose extents touch, chained)
    // The previous group is cleared completely; the rest of the class fades like everything else.
    function browseList(members) {
      const lisaRegions = current === "lisa";
      const items = [];
      members.forEach(l => {
        const b = partBox(l); if (!b) return;
        const pr = (l.feature && l.feature.properties) || {};
        items.push({ l, b, pr, region: !!pr.cntry, cntry: pr.cntry ? displayName(pr.cntry) : null, nm: memberName(l) });
      });
      // group keys: union-find for LISA clusters, country for other regions, place name otherwise
      const parent = items.map((_, i) => i);
      const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
      if (lisaRegions) {
        const bb = items.map(it => { try { return it.l.getBounds ? it.l.getBounds().pad(0.02) : null; } catch (_) { return null; } });
        for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++)
          if (items[i].region && items[j].region && bb[i] && bb[j] && bb[i].intersects(bb[j])) parent[find(i)] = find(j);
      }
      const by = new Map();
      items.forEach((it, i) => {
        const key = !it.region ? "p:" + it.nm : lisaRegions ? "c:" + find(i) : "n:" + it.cntry;
        const g = by.get(key) || { layers: [], parts: [], countries: new Map(), pt: !!it.b.pt, region: it.region, ar: -1, place: it.nm, z: map.getZoom() };
        g.layers.push(it.l);
        if (it.region) { g.parts.push(it.b); g.countries.set(it.cntry, (g.countries.get(it.cntry) || 0) + 1); }
        else { const ar = it.b.pt ? 0 : (it.b.x1 - it.b.x0) * (it.b.y1 - it.b.y0); if (ar > g.ar) { g.ar = ar; g.parts = [it.b]; } }
        by.set(key, g);
      });
      const list = [...by.values()].map(g => {
        const box = g.parts.reduce((a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), pt: a.pt && b.pt }));
        let name = g.place;
        if (g.region) {
          const cs = [...g.countries.keys()], nr = g.layers.length;
          const where = cs.length <= 2 ? cs.join(" and ") : cs.slice(0, 2).join(", ") + " and " + (cs.length - 2) + " more";
          name = nr === 1 ? g.place : where + " (" + nr + " regions)";
        }
        return { name, layers: g.layers, box, region: g.region, z: g.z };
      });
      return list.sort((a, b) => (a.box.x0 + a.box.x1) - (b.box.x0 + b.box.x1));
    }
    // style one class member for the current step: lit and outlined, or faded with the rest
    function browseStyle(l) {
      if (!browse || !browse.list.length) return;
      const on = browse.list[browse.i].layers.indexOf(l) !== -1;
      if (!browse.members.has(l)) return;
      if (l.getLatLng && l._base) {   // circle markers
        l.setStyle(on ? Object.assign({}, l._base, { color: "#1a1814", weight: 2.5 }) : fadeStyle(l._base));
        const t = l.getTooltip && l.getTooltip(), te = t && t.getElement && t.getElement();
        if (te) te.classList.toggle("is-faded", !on);
      } else if (l.setStyle) {
        if (on) l.setStyle({ color: "#1a1814", weight: 2, opacity: 1 });
        else l.setStyle(fadeStyle(Object.assign({ fillOpacity: 0.2 }, l.options)));
      }
      if (on && l.bringToFront) l.bringToFront();
    }
    function browseShow(lyr, first) {
      const e = browse.list[browse.i];
      lyr._isoRestyle();
      browse.members.forEach(l => {
        browseStyle(l);
        // hover-out restores a layer's base style: re-apply the step's styling after it
        if (!l._brwHook) { l._brwHook = true; l.on("mouseout", () => { if (browse && browse.members.has(l)) browseStyle(l); }); }
      });
      const ins = coverInsets("iso") || { l: 16, t: 16, r: 16, b: 16 };
      const sz = map.getSize(), w = sz.x - ins.l - ins.r, h = sz.y - ins.t - ins.b;
      if (w < 40 || h < 40) return;
      const k0 = Math.pow(2, map.getZoom() - e.z);   // box was measured at zoom e.z
      const bx0 = e.box.x0 * k0, bx1 = e.box.x1 * k0, by0 = e.box.y0 * k0, by1 = e.box.y1 * k0, z0 = map.getZoom();
      const bw = Math.max(bx1 - bx0, 1), bh = Math.max(by1 - by0, 1);
      // capped so the neighbors stay in view (hub 2026.11.26): regions 5, countries 4, points 3.5
      const cap = e.box.pt ? 3.5 : e.region ? 5 : 4;
      const z = Math.max(map.getMinZoom(), Math.min(cap, z0 + Math.log2(Math.min(w / bw, h / bh)) - (e.box.pt ? 0.35 : 0.9)));
      const k = Math.pow(2, z - z0);
      const c = L.point((bx0 + bx1) / 2 * k + (ins.r - ins.l) / 2, (by0 + by1) / 2 * k + (ins.b - ins.t) / 2);
      map.flyTo(map.unproject(c, z), z, { duration: first ? 0.6 : 0.8 });
    }
    function wireIso(unit) {
      if (!legendEl) return;
      legendEl.querySelectorAll("[data-iso]").forEach(b =>
        b.addEventListener("click", () => isolate(b.getAttribute("data-iso"), b.getAttribute("data-iso-label"), unit)));
      syncIsoUi();
    }
    // Esc clears isolation, but an Esc that closes an open popup only closes the popup
    document.addEventListener("keydown", e => { if (e.key === "Escape" && isoKey != null && !el.querySelector(".leaflet-popup")) clearIso(true); });
    // ramp legend: each of the 8 bins is a button (bins with nothing in them stay plain), plus No data.
    // binOf(i) -> [lo, hi] of bin i in data units; counts[i] = members in bin i; counts.nd = no-data members.
    const rampLegend = (label, binOf, counts, unit) => {
      if (!legendEl) return;
      const binBtn = (c, i) => {
        const f3 = v => Number(v).toFixed(3).replace(/0$/, "");   // 0.125 stays 0.125, 0.250 -> 0.25
        const [a, z] = binOf(i), lbl = f3(a) + "&ndash;" + f3(z);
        return counts[i]
          ? `<button type="button" class="lg-bin" style="background:${c}" data-iso="b${i}" data-iso-label="${lbl}" aria-pressed="false" aria-label="${lbl.replace("&ndash;", " to ")}, ${counts[i]} ${unit}" title="${lbl}: ${counts[i]} ${unit}. Click to show only these"></button>`
          : `<span class="lg-bin is-empty" style="background:${c}" title="${lbl}: none"></span>`;
      };
      legendEl.innerHTML =
        `<span class="ramp ramp-bins" role="group" aria-label="Score ranges">${RAMP_HEX.map(binBtn).join("")}</span>` +
        `<span>${label}</span>` +
        (counts.nd ? `<button type="button" class="lg-key lg-nd" data-iso="nd" data-iso-label="No data" aria-pressed="false" title="Click to show only places with no data"><span class="swatch" style="background:${NODATA}"></span>No data</button>` : "");
      wireIso(unit);
    };
    // swatch legend rows as isolate buttons
    const keyBtn = (key, swatchHtml, text, labelText) =>
      `<button type="button" class="lg-key" data-iso="${key}" data-iso-label="${labelText || text}" aria-pressed="false">${swatchHtml}${text}</button>`;
    const binIndex = t => Math.min(RAMP.length - 1, Math.floor(Math.max(0, Math.min(1, t)) * RAMP.length));
    // circle markers (corridors, monetization): m._isoKey + m._base set at build; labels fade with them
    function markerRestyle(m) {
      const off = isFaded(m._isoKey);
      m.setStyle(off ? fadeStyle(m._base) : m._base);
      const t = m.getTooltip && m.getTooltip(), te = t && t.getElement && t.getElement();
      if (te) te.classList.toggle("is-faded", off);
      if (isoKey != null && !off) m.bringToFront();
    }
    const markerHooks = (lyr) => {
      lyr._isoRestyle = () => lyr.eachLayer(markerRestyle);
      lyr._isoMembers = key => { const out = []; lyr.eachLayer(m => { if (m._isoKey === key) out.push(m); }); return out; };
    };
    // simple click popup for the secondary layers (subnational, corridors, clusters)
    function simplePopup(latlng, html) {
      keepPopupInside(L.popup(Object.assign({ className: "peek-popup peek-min", maxWidth: 244, minWidth: 168, closeButton: true }, popupPan(map)))
        .setLatLng(latlng).setContent(html).openOn(map), map);
    }

    // ---- layer registry: each builds (lazily) a Leaflet layer + sets legend/count text ----
    const built = {};      // name -> Leaflet layer
    let current = null;    // name of active layer
    let _atlas = null, _scores = null, _overlay = null, _lisa = null;

    function getAtlas() {
      return _atlas ? Promise.resolve(_atlas) :
        fetch("https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json").then(r => r.json()).then(a => (_atlas = a));
    }
    // overlay.json carries bare NaN tokens (comp for unscored countries), which Python writes
    // but browser JSON.parse rejects. Load as text and neutralise bare NaN/Infinity -> null so
    // the hotspots + corridors layers can read it without touching the upstream data file.
    function fetchJsonLoose(path) {
      return fetch(rel(path)).then(r => r.text()).then(t =>
        JSON.parse(t.replace(/\b-?(?:NaN|Infinity)\b/g, "null")));
    }
    function getOverlay() {
      return _overlay ? Promise.resolve(_overlay) :
        fetchJsonLoose("data/overlay.json").then(d => (_overlay = d));
    }
    function getLisaAdmin1() {
      return _lisa ? Promise.resolve(_lisa) :
        fetch(rel("data/lisa_admin1.json")).then(r => r.json()).then(d => (_lisa = d));
    }

    // --- COMPOSITE ---
    function buildComposite() {
      return Promise.all([loadScores(), getAtlas()]).then(([scores, atlas]) => {
        _scores = scores;
        const byName = {}; scores.countries.forEach(c => { byName[c.name.toLowerCase()] = c; });
        const recFor = f => {
          const nm = (f.properties && f.properties.name || "").toLowerCase();
          return byName[nm] || (ATLAS_ALIAS[nm] ? byName[ATLAS_ALIAS[nm]] : null);
        };
        const geo = splitAntimeridian(topojson.feature(atlas, atlas.objects.countries));
        // Antarctica is off every map (as on the basemap); its outline showed as a grey line once the
        // view could reach below the -62 crop beside the legend
        geo.features = geo.features.filter(f => f.properties.name !== "Antarctica");
        // selected country: 2px accent stroke while its popup is open; hover stays ink
        let sel = null;
        const SEL = { weight: 2, color: "#5b2414" };
        const keyOf = f => {
          const rec = recFor(f);
          const v = rec && rec.scored ? rec[phase] : null;
          return v == null ? "nd" : "b" + binIndex(v);
        };
        const lyr = L.geoJSON(geo, {
          style: f => {
            const rec = recFor(f);
            const v = rec && rec.scored ? rec[phase] : null;
            const k = keyOf(f);
            // isolating "No data": fill those countries so they can be seen at all
            if (isoKey === "nd" && k === "nd" && (f.properties.name || "") !== "Antarctica") return { color: "#6b665c", weight: 0.8, fillColor: NODATA, fillOpacity: 0.95 };
            const s = { color: "#888", weight: 0.4, fillColor: rampColor(v, 1.0), fillOpacity: v == null ? 0.0 : 0.88 };
            return isFaded(k) ? fadeStyle(s) : s;
          },
          onEachFeature: (f, l) => {
            const rec = recFor(f);
            l.on("mousemove", e => {
              let html;
              if (rec && rec.scored) {
                const b = bandText(rec);
                html = `<b>${displayName(rec.name)}</b><br>` + (phase === "composite" ? "" :
                  `${PHASE[phase].label} <span class="v">${rec[phase] == null ? "not scored" : fmt(rec[phase])}</span><br>`) +
                  `Structural risk <span class="v">${fmt(rec.composite)}</span><br>Rank ${rec.rank}${b ? ` <span class="muted">(band ${b})</span>` : ""} of ${scores.meta.n_scored}` +
                  (rec.low_confidence ? `<br><span class="muted">Lower-confidence score (${(rec.n_domains || 11) - rec.domains_not_scored} of ${rec.n_domains || 11} domains)</span>` : "");
              } else html = `<b>${displayName(rec ? rec.name : f.properties.name)}</b><br><span class="muted">Not scored: the data are too thin for a fair comparison</span>`;
              hover(html, e);
              if (l !== sel) { l.setStyle({ weight: 1.2, color: "#1a1814" }); l.bringToFront(); }
            });
            l.on("mouseout", () => {
              hover(null);
              if (l !== sel) lyr.resetStyle(l);
              if (sel) sel.bringToFront();
            });
            l.on("click", e => {
              if (!(rec && rec.scored)) return;
              L.DomEvent.stopPropagation(e);
              const pop = openCountryPeek(rec, e.latlng, map, scores.meta, opts.onCountryClick);
              if (!pop) return;
              sel = l; l.setStyle(SEL); l.bringToFront();
              pop.on("remove", () => { if (sel === l) { sel = null; lyr.resetStyle(l); } });
            });
          },
        });
        const phaseMax = k => Math.max(...scores.countries.filter(c => c.scored && c[k] != null).map(c => c[k]));
        // isolation hooks: one class per ramp bin of the shown phase, plus "nd" (not scored / no polygon match)
        lyr._isoKeyOf = l => keyOf(l.feature);
        lyr._isoRestyle = () => { lyr.resetStyle(); if (isoKey != null) lyr.eachLayer(l => { if (keyOf(l.feature) === isoKey) l.bringToFront(); }); };
        lyr._isoMembers = key => {
          const seen = new Set(), out = [];
          lyr.eachLayer(l => {
            if (keyOf(l.feature) !== key) return;
            const nm = (l.feature.properties.name || "").toLowerCase();
            if (key === "nd" && nm === "antarctica") return;
            out.push(l); seen.add(nm);
          });
          out._n = seen.size;
          if (key === "nd") {
            const nUns = scores.countries.filter(c => !c.scored).length;
            out._text = seen.size + " places: " + nUns + " unscored countries, the rest territories the index does not cover";
          }
          return out;
        };
        const binCounts = () => {
          const c = {}; const seen = new Set();
          lyr.eachLayer(l => {
            const nm = (l.feature.properties.name || "").toLowerCase();
            if (seen.has(nm) || nm === "antarctica") return; seen.add(nm);
            const k = keyOf(l.feature), i = k === "nd" ? "nd" : +k.slice(1);
            c[i] = (c[i] || 0) + 1;
          });
          return c;
        };
        const fixedBin = i => [i / RAMP.length, (i + 1) / RAMP.length];
        lyr._onShow = () => {
          if (phase === "composite") {
            rampLegend("Less &rarr; more of the conditions that enable forced labor", fixedBin, binCounts(), "countries");
            if (legendNoteEl) legendNoteEl.innerHTML = "1.0 is a theoretical worst; the highest real score is near " + fmt(_scores.meta.composite_max) + ". Click a country for a quick look.";
            setAux("The published national score. Click a country for a quick look.");
            setIntro("Country composite risk", "Each country's score from 0 to 1 for the structural conditions that enable forced labor, combining Recruitment (how exposed people are to being drawn in) and Exploitation (how much room there is for abuse to go unchecked). Darker means more of those conditions. It measures conditions, not how many people are in forced labor. " + _scores.meta.n_scored + " of " + _scores.meta.n_universe + " countries are scored; the rest stay grey. Use the buttons under the layer list to see Recruitment or Exploitation on its own.");
          } else {
            rampLegend(phase === "R" ? "Less &rarr; more vulnerability to recruitment" : "Less &rarr; more room for unchecked exploitation", fixedBin, binCounts(), "countries");
            if (legendNoteEl) legendNoteEl.innerHTML = "Continuous scale, no tiers. 1.0 is a theoretical worst; the highest real " + PHASE[phase].short + " score is near " + fmt(phaseMax(phase)) + ".";
            setAux("");
            setIntro(phase === "R" ? "Recruitment (R)" : "Exploitation (E)", phase === "R"
              ? "How vulnerable a country's workers are to being drawn into forced labor in the first place: the conditions around recruitment, before any abuse happens. Same 0 to 1 scale as the composite; darker means more vulnerability. This is one of the two halves of the composite score."
              : "How much room there is for exploitation to continue unchecked once someone is working: the conditions that let abuse go unseen, unpunished or unescapable. Same 0 to 1 scale as the composite; darker means more room. This is the other half of the composite score.");
          }
          setCount(_scores.meta.n_scored + " of " + _scores.meta.n_universe + " countries scored");
        };
        lyr._setPhase = () => { clearIso(true); map.closePopup(); hover(null); lyr.resetStyle(); lyr._onShow(); };
        return lyr;
      });
    }

    // --- SUBNATIONAL ---
    function buildSubnational() {
      return Promise.all([
        fetch(rel("data/admin1_risk.topojson")).then(r => r.json()),
        getAtlas(),
      ]).then(([topo, atlas]) => {
        const obj = topo.objects[Object.keys(topo.objects)[0]];
        const geo = splitAntimeridian(topojson.feature(topo, obj));
        let lo = 1, hi = 0, n = 0;
        const covered = new Set();
        geo.features.forEach(f => { const v = f.properties.risk, cc = (f.properties.cntry || "").toLowerCase(); if (cc) covered.add(cc); if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); n++; } });
        const lyr = L.layerGroup();
        // admin-1 risk surface (original colouring; no-data regions pale, no grey world fill)
        const keyOf = f => f.properties.risk == null ? "nd" : "b" + binIndex((f.properties.risk - lo) / (hi - lo || 1));
        const surf = L.geoJSON(geo, {
          style: f => {
            const v = f.properties.risk;
            if (isoKey === "nd" && v == null) return { color: "#6b665c", weight: 0.5, fillColor: NODATA, fillOpacity: 0.95 };
            const s = v == null ? { color: "#bbb", weight: 0.2, fillColor: "#d9d4c8", fillOpacity: 0.35 }
              : { color: "#fff", weight: 0.25, fillColor: rampStretch(v, lo, hi), fillOpacity: 0.9 };
            return isFaded(keyOf(f)) ? fadeStyle(s) : s;
          },
          onEachFeature: (f, l) => {
            const p = f.properties;
            l.on("mousemove", e => {
              let html = `<b>${p.name || displayName(p.cntry)}</b><br><span class="muted">${displayName(p.cntry)}</span>`;
              html += p.risk != null ? `<br>Local risk surface <span class="v">${fmt(p.risk)}</span>` : `<br><span class="muted">Mapped here, but the local census sample is too thin for a reliable estimate</span>`;
              hover(html, e); l.setStyle({ weight: 1.0, color: "#1a1814" }); l.bringToFront();
            });
            l.on("mouseout", () => { hover(null); surf.resetStyle(l); });
            l.on("click", e => {
              L.DomEvent.stopPropagation(e);
              const body = p.risk != null
                ? `<div class="pk-row">Local risk surface <span class="v">${fmt(p.risk)}</span></div>`
                : `<div class="pk-note">Mapped here, but the local census sample is too thin for a reliable estimate.</div>`;
              simplePopup(e.latlng, `<div class="pk-t">${p.name || displayName(p.cntry)}</div><div class="pk-sub">${displayName(p.cntry)}</div>${body}`);
            });
          },
        });
        // no-data countries: same light base as before (no fill), but HOVER reveals "no data"
        // so a blank country reads as not-measured rather than low-risk. Each country once.
        const world = splitAntimeridian(topojson.feature(atlas, atlas.objects.countries));
        const seen = new Set();
        const ndFeatures = world.features.filter(f => {
          const nm = (f.properties.name || "").toLowerCase();
          if (!nm || nm === "antarctica" || seen.has(nm)) return false;
          seen.add(nm);
          return !(covered.has(nm) || (ATLAS_ALIAS[nm] && covered.has(ATLAS_ALIAS[nm])));
        });
        const ndLayer = L.geoJSON({ type: "FeatureCollection", features: ndFeatures }, {
          style: f => isoKey === "nd" && (f.properties.name || "") !== "Antarctica" ? { color: "#6b665c", weight: 0.5, fillColor: NODATA, fillOpacity: 0.95 }
            : { color: "#cfcabd", weight: 0.2, fillColor: "#ddd7c9", fillOpacity: 0 },
          onEachFeature: (f, l) => {
            l.on("mousemove", e => {
              hover(`<b>${displayName(f.properties.name)}</b><br><span class="muted">No data: not represented in this layer (not low-risk)</span>`, e);
              l.setStyle({ fillOpacity: 0.4, weight: 0.7, color: "#999" }); l.bringToFront();
            });
            l.on("mouseout", () => { hover(null); ndLayer.resetStyle(l); });  // style fn is isolation-aware
            l.on("click", e => {
              L.DomEvent.stopPropagation(e);
              simplePopup(e.latlng, `<div class="pk-t">${displayName(f.properties.name)}</div>${NO_SURFACE("country")}`);
            });
          },
        });
        lyr.addLayer(ndLayer);
        lyr.addLayer(surf);
        lyr._isoRestyle = () => {
          surf.resetStyle(); ndLayer.resetStyle();
          if (isoKey != null) surf.eachLayer(l => { if (keyOf(l.feature) === isoKey) l.bringToFront(); });
        };
        lyr._isoMembers = key => {
          const out = [];
          surf.eachLayer(l => { if (keyOf(l.feature) === key) out.push(l); });
          if (key === "nd") {
            const nReg = out.length; let nC = 0;
            ndLayer.eachLayer(l => { if ((l.feature.properties.name || "") !== "Antarctica") { out.push(l); nC++; } });
            out._text = nReg.toLocaleString() + " thin-sample regions, " + nC + " countries and territories with no surface";
          }
          return out;
        };
        const counts = {};
        surf.eachLayer(l => { const k = keyOf(l.feature), i = k === "nd" ? "nd" : +k.slice(1); counts[i] = (counts[i] || 0) + 1; });
        counts.nd = (counts.nd || 0) + ndLayer.getLayers().length;
        lyr._onShow = () => {
          rampLegend("Lower &rarr; higher local risk (range-stretched)", i => [lo + (hi - lo) * i / RAMP.length, lo + (hi - lo) * (i + 1) / RAMP.length], counts, "regions");
          if (legendNoteEl) legendNoteEl.innerHTML = "Admin-1 surface where IPUMS census data allow (" + covered.size + " countries). Hover a country with no surface to confirm &ldquo;no data&rdquo;: not represented, not low-risk.";
          setCount(n.toLocaleString() + " regions &middot; " + covered.size + " countries covered");
          setAux("Risk inside countries, where census data allow.");
          setIntro("Subnational risk surface", "A country average can hide regions that fare far worse. This layer shades " + n.toLocaleString() + " first-level regions (states and provinces) across " + covered.size + " countries where census microdata allow, on a range-stretched scale so the differences inside each country show. Countries without census coverage have no surface: that means no data, not low risk. Hover a region to see its local score.");
        };
        return lyr;
      });
    }

    // --- LABOR-EXPORT PRESSURE (remittance dependence; origin economies) ---
    // The overlay carries an "inbound" migrant-share proxy too, but it did not capture real
    // destination demand (it flagged origin countries), so only the meaningful origin-side
    // signal is shown: how strongly an economy relies on labor sent abroad (remittances %GDP).
    function buildMonetization() {
      // Monetization lens overlay: the two Product-2 domains (transnational
      // concealment, cash & informal retention). Computed by the pipeline,
      // deliberately EXCLUDED from the composite — shown here as its own layer
      // so the financial architecture is visible next to the risk map.
      return Promise.all([getOverlay(), loadDomains()]).then(([ov, domains]) => {
        const lyr = L.layerGroup();
        const MA = "domain-a-transnational-concealment", MB = "domain-b-cash-informal-retention";
        const ramp = v => v >= 0.66 ? "#a8320a" : v >= 0.45 ? "#b07d1e" : "#8b857a";   // rust / ochre / taupe
        const rows = [];
        (ov.corridor || []).forEach(c => {
          if (!c.cent) return;
          const d = domains[c.iso3]; if (!d) return;
          const a = d[MA] && d[MA].scored ? d[MA].score : null;
          const b = d[MB] && d[MB].scored ? d[MB].score : null;
          if (a == null && b == null) return;
          const lens = a != null && b != null ? (a + b) / 2 : (a != null ? a : b);
          rows.push({ c, a, b, lens });
        });
        rows.sort((x, y) => y.lens - x.lens);
        const label = new Set(rows.slice(0, 12).map(r => r.c.iso3));
        const fmt2 = v => v == null ? "not scored" : fmt(v);
        rows.forEach(({ c, a, b, lens }) => {
          const rad = Math.max(4, Math.min(16, 3 + lens * 14));
          const m = L.circleMarker([c.cent[0], c.cent[1]], {
            radius: rad, fillColor: ramp(lens), color: "#fff", weight: 1, fillOpacity: 0.8,
          });
          m._base = { fillColor: ramp(lens), color: "#fff", weight: 1, fillOpacity: 0.8, opacity: 1 };
          m._isoKey = lens >= 0.66 ? "high" : lens >= 0.45 ? "mod" : "low"; m._isoName = displayName(c.name);
          const tip = `<b>${displayName(c.name)}</b><br>Monetization lens: <span class="v">${fmt(lens)}</span><br>Concealment ${fmt2(a)} &middot; Retention ${fmt2(b)}<br><span class="muted">Not part of the composite score</span>`;
          m.on("mousemove", e => { hover(tip, e); m.setStyle({ weight: 1.5, color: "#1a1814", fillOpacity: 0.95 }); m.bringToFront(); });
          m.on("mouseout", () => { hover(null); markerRestyle(m); });
          m.on("click", e => {
            L.DomEvent.stopPropagation(e);
            simplePopup(e.latlng, `<div class="pk-t">${displayName(c.name)}</div><div class="pk-sub">Monetization lens (not in the score)</div><div class="pk-row">Transnational concealment <span class="v">${fmt2(a)}</span></div><div class="pk-row">Cash &amp; informal retention <span class="v">${fmt2(b)}</span></div><div class="pk-row"><span class="muted">Where proceeds could be hidden and kept. This is the disruption read and is excluded from the published risk score.</span></div>`);
          });
          if (label.has(c.iso3)) m.bindTooltip(displayName(c.name), { permanent: true, direction: "right", offset: [rad - 2, 0], className: "corridor-label" });
          lyr.addLayer(m);
        });
        markerHooks(lyr);
        lyr._onShow = () => {
          const sw = c => `<span class="swatch" style="background:${c}"></span>`;
          if (legendEl) { legendEl.innerHTML =
            keyBtn("low", sw("#8b857a"), "lower lens score", "lower lens scores, below 0.45") +
            keyBtn("mod", sw("#b07d1e"), "moderate", "moderate lens scores, 0.45 to 0.66") +
            keyBtn("high", sw("#a8320a"), "higher: proceeds easiest to conceal &amp; retain", "higher lens scores, 0.66 and up");
            wireIso("countries"); }
          if (legendNoteEl) legendNoteEl.innerHTML = "The financial architecture lens: how readily the proceeds of exploitation could be moved across borders (concealment) and kept off the books (retention). Computed by the same pipeline, <b>deliberately excluded from the composite score</b> to avoid double-counting governance; shown here so the money side is visible beside the risk side.";
          setCount(rows.length + " countries with a lens score");
          setAux("The disruption read: where follow-the-money interventions have the most to act on.");
          setIntro("Monetization lens", "The money side of forced labor: how readily the proceeds of exploitation can be moved across borders (concealment) and kept off the books (retention). Each country gets a lens score from 0 to 1, and a higher score means the proceeds are easier to hide and keep. It is built by the same pipeline but deliberately left out of the composite score, so governance is not counted twice. Read it beside the risk map, not as part of it.");
        };
        return lyr;
      });
    }

    function buildCorridors() {
      return getOverlay().then(ov => {
        const lyr = L.layerGroup();
        // structural-risk line: many corridor economies are not in the scored composite, so
        // explain the blank rather than printing a bare dash.
        const riskLine = comp => comp != null
          ? `Structural risk: <span class="v">${fmt(comp)}</span>`
          : `<span class="muted">Not scored in the composite: this country is missing data the national score needs.</span>`;
        // ORIGIN side: remittance INFLOW dependence (%GDP, normalized) — labor-exporting economies
        const inRows = ov.corridor
          .filter(c => c.cent && c.out != null && c.out >= 0.15)
          .sort((a, b) => (b.out || 0) - (a.out || 0));
        const inLabel = new Set(inRows.slice(0, 12).map(c => c.iso3));
        const inM = [], outM = [];   // labelled markers, largest first on each side
        inRows.forEach(c => {
          const rad = Math.max(6, Math.min(18, 6 + c.out * 12));
          const m = L.circleMarker([c.cent[0], c.cent[1]], {
            radius: rad, fillColor: "#5b2414", color: "#fff", weight: 1, fillOpacity: 0.8,
          });
          m._base = { fillColor: "#5b2414", color: "#fff", weight: 1, fillOpacity: 0.8, opacity: 1 }; m._isoKey = "origin"; m._isoName = displayName(c.name);
          const tip = `<b>${displayName(c.name)}</b><br>Origin: labor-export pressure<br>Remittances received: <span class="v">${c.out}</span> (%GDP, normalized)<br>${riskLine(c.comp)}`;
          m.on("mousemove", e => { hover(tip, e); m.setRadius(rad + 2); m.setStyle({ weight: 1.5, color: "#1a1814", fillOpacity: 0.95 }); m.bringToFront(); });
          m.on("mouseout", () => { hover(null); m.setRadius(rad); markerRestyle(m); });
          m.on("click", e => {
            L.DomEvent.stopPropagation(e);
            simplePopup(e.latlng, `<div class="pk-t">${displayName(c.name)}</div><div class="pk-sub">Origin: labor-export pressure</div><div class="pk-row">Remittances received <span class="v">${c.out}</span> <span class="muted">(%GDP, normalized)</span></div><div class="pk-row">${riskLine(c.comp)}</div>`);
          });
          if (inLabel.has(c.iso3)) { m.bindTooltip(displayName(c.name), { permanent: true, direction: "right", offset: [rad - 2, 0], className: "corridor-label corridor-src" }); inM.push(m); }
          lyr.addLayer(m);
        });
        // DEMAND side: remittance OUTFLOWS (%GDP) — migrant-destination economies (Gulf, etc.)
        const outRows = ov.corridor
          .filter(c => c.cent && c.rout != null && c.rout >= 1.5)
          .sort((a, b) => (b.rout || 0) - (a.rout || 0));
        const outLabel = new Set(outRows.slice(0, 12).map(c => c.iso3));
        outRows.forEach(c => {
          const rad = Math.max(5, Math.min(16, 4.5 + Math.sqrt(c.rout) * 2.4));
          const m = L.circleMarker([c.cent[0], c.cent[1]], {
            radius: rad, fillColor: "#a8320a", color: "#fff", weight: 1, fillOpacity: 0.78,
          });
          m._base = { fillColor: "#a8320a", color: "#fff", weight: 1, fillOpacity: 0.78, opacity: 1 }; m._isoKey = "dest"; m._isoName = displayName(c.name);
          const tip = `<b>${displayName(c.name)}</b><br>Destination: labor demand<br>Remittances sent abroad: <span class="v">${c.rout}%</span> of GDP<br>${riskLine(c.comp)}`;
          m.on("mousemove", e => { hover(tip, e); m.setRadius(rad + 2); m.setStyle({ weight: 1.5, color: "#1a1814", fillOpacity: 0.95 }); m.bringToFront(); });
          m.on("mouseout", () => { hover(null); m.setRadius(rad); markerRestyle(m); });
          m.on("click", e => {
            L.DomEvent.stopPropagation(e);
            simplePopup(e.latlng, `<div class="pk-t">${displayName(c.name)}</div><div class="pk-sub">Destination: labor demand</div><div class="pk-row">Remittances sent abroad <span class="v">${c.rout}%</span> <span class="muted">of GDP</span></div><div class="pk-row">${riskLine(c.comp)}</div>`);
          });
          if (outLabel.has(c.iso3)) { m.bindTooltip(displayName(c.name), { permanent: true, direction: "left", offset: [-(rad - 2), 0], className: "corridor-label corridor-dem" }); outM.push(m); }
          lyr.addLayer(m);
        });
        // Label declutter: on a small map the permanent labels pile up (the Gulf, Central America,
        // Central Asia at 375). Walk the labels biggest-first, alternating origin and destination,
        // and hide any that would overlap one already shown. Re-run after every zoom.
        const ranked = [];
        for (let i = 0; i < Math.max(inM.length, outM.length); i++) { if (inM[i]) ranked.push(inM[i]); if (outM[i]) ranked.push(outM[i]); }
        const declutter = () => {
          if (!map.hasLayer(lyr)) return;
          const placed = [], box = map.getContainer().getBoundingClientRect();
          ranked.forEach(m => {
            const t = m.getTooltip && m.getTooltip(), el = t && t.getElement && t.getElement();
            if (!el) return;
            el.style.visibility = "";
            const r = el.getBoundingClientRect();
            const out = r.left < box.left + 2 || r.right > box.right - 2;   // never cut off at the map edge
            const hit = out || placed.some(q => r.left < q.right + 3 && q.left < r.right + 3 && r.top < q.bottom + 1 && q.top < r.bottom + 1);
            if (hit) el.style.visibility = "hidden"; else placed.push(r);
          });
        };
        map.on("zoomend", () => setTimeout(declutter, 0));
        lyr.on("add", () => setTimeout(declutter, 60));
        markerHooks(lyr);
        lyr._onShow = () => {
          const sw = c => `<span class="swatch" style="background:${c}"></span>`;
          if (legendEl) { legendEl.innerHTML =
            keyBtn("origin", sw("#5b2414"), "Origin: labor-export pressure (remittances received, %GDP)", "origin economies") +
            keyBtn("dest", sw("#a8320a"), "Destination: labor demand (remittances sent abroad, %GDP)", "destination economies");
            wireIso("economies"); }
          if (legendNoteEl) legendNoteEl.innerHTML = "Deep brown = origin economies reliant on labor sent abroad (remittance <b>inflows</b>). Rust = destination economies whose residents send the most money home (remittance <b>outflows</b>), the demand side, where migrant labor concentrates (the Gulf, Luxembourg, Switzerland). A proxy for migration corridors, not a flow map; neither side is part of the composite score.";
          setCount(inRows.length + " origin &middot; " + outRows.length + " destination economies");
          setAux("Both sides of the labor corridor: where workers leave, and where demand pulls them.");
          setIntro("Labor migration pressure", "Remittances, the money migrant workers send home, used as a stand-in for migration corridors. Deep brown circles are origin economies that rely on labor sent abroad (remittances received, as a share of GDP). Rust circles are destination economies whose residents send the most money abroad (remittances sent, as a share of GDP), which is where migrant labor concentrates. Bigger circles mean a bigger share. It is a proxy, not a flow map, and neither side is part of the composite score.");
        };
        return lyr;
      });
    }

    // --- LISA clusters (SUBNATIONAL admin-1) ---
    // Local Moran's I clusters on the admin-1 risk surface. Geometry from admin1_risk.topojson
    // (object "admin1"); join by feature properties.id to lisa_admin1.json. Colour each region by
    // its cluster class; the legend lists only the classes actually present (so the rare High-Low /
    // Low-High outliers appear and empty boxes do not).
    function buildLisa() {
      return Promise.all([
        fetch(rel("data/admin1_risk.topojson")).then(r => r.json()),
        getLisaAdmin1(),
      ]).then(([topo, clusters]) => {
        const obj = topo.objects.admin1 || topo.objects[Object.keys(topo.objects)[0]];
        const geo = splitAntimeridian(topojson.feature(topo, obj));
        const FILL = {
          ...LISA_COL,   // the one LISA palette (the only blue on the site)
          "Not-Significant": "#e7e3d9", "Isolate (no neighbors)": "#e7e3d9",
        };
        const FRIENDLY = {
          "High-High": "High-High (high-risk belt)", "Low-Low": "Low-Low (cold belt)",
          "High-Low": "High-Low (hidden hotspot)", "Low-High": "Low-High (relief pocket)",
          "Not-Significant": "Not significant", "Isolate (no neighbors)": "Isolate (no neighbors)",
        };
        const present = {};        // cluster class -> count, only those that occur on the map
        geo.features.forEach(f => {
          const rec = clusters[f.properties.id];
          f.properties._lisa = rec || null;
          if (rec) present[rec.cluster] = (present[rec.cluster] || 0) + 1;
        });
        const keyOf = f => { const rec = f.properties._lisa; return !rec ? "none" : rec.cluster.indexOf("Isolate") === 0 ? "Isolate (no neighbors)" : rec.cluster; };
        const lyr = L.geoJSON(geo, {
          style: f => {
            const rec = f.properties._lisa;
            if (!rec) return isoKey != null ? fadeStyle({ color: "#cfcabd", weight: 0.15, fillColor: "#e7e3d9", fillOpacity: 0.35 }) : { color: "#cfcabd", weight: 0.15, fillColor: "#e7e3d9", fillOpacity: 0.35 };
            const k = keyOf(f);
            // the isolated class always draws at full strength (Low-Low and Not significant are faint by default)
            // rare classes (the outliers: 1 and 5 regions) get a heavy outline so they can be found at all
            if (isoKey != null && k === isoKey) return { color: "#1a1814", weight: (present[k] || 0) <= 12 ? 2.6 : 0.6, fillColor: FILL[rec.cluster] || "#c9c3b5", fillOpacity: 0.95 };
            const faint = rec.cluster === "Not-Significant" || rec.cluster.indexOf("Isolate") === 0 || rec.cluster === "Low-Low";
            const s = { color: "#fff", weight: 0.25, fillColor: FILL[rec.cluster] || "#e7e3d9", fillOpacity: faint ? 0.45 : 0.88 };
            return isFaded(k) ? fadeStyle(s) : s;
          },
          onEachFeature: (f, l) => {
            const p = f.properties, rec = p._lisa;
            const lbl = rec ? (rec.cluster.indexOf("Isolate") === 0 ? "Isolate (no neighbors)" : rec.cluster) : null;
            l.on("mousemove", e => {
              if (rec) {
                hover(`<b>${rec.name || p.name}</b><br><span class="muted">${displayName(p.cntry) || rec.iso3 || ""}</span><br>Cluster: <span class="v">${lbl}</span>`, e);
              } else {
                hover(`<b>${p.name || displayName(p.cntry)}</b><br><span class="muted">${displayName(p.cntry)}</span><br><span class="muted">Not in cluster analysis</span>`, e);
              }
              l.setStyle({ weight: 1.1, color: "#1a1814" }); l.bringToFront();
            });
            l.on("mouseout", () => { hover(null); lyr.resetStyle(l); });
            l.on("click", e => {
              L.DomEvent.stopPropagation(e);
              const body = rec
                ? `<div class="pk-row">Cluster <span class="v">${FRIENDLY[rec.cluster] || lbl}</span></div>`
                : `<div class="pk-note">Not part of the cluster analysis.</div>`;
              simplePopup(e.latlng, `<div class="pk-t">${(rec && rec.name) || p.name || displayName(p.cntry)}</div><div class="pk-sub">${displayName(p.cntry) || (rec && rec.iso3) || ""}</div>${body}`);
            });
          },
        });
        lyr._isoRestyle = () => { lyr.resetStyle(); if (isoKey != null) lyr.eachLayer(l => { if (keyOf(l.feature) === isoKey) l.bringToFront(); }); };
        lyr._isoMembers = key => { const out = []; lyr.eachLayer(l => { if (keyOf(l.feature) === key) out.push(l); }); return out; };
        lyr._onShow = () => {
          // legend rows: only the cluster classes present, interesting outliers included.
          const order = ["High-High", "Low-Low", "High-Low", "Low-High", "Not-Significant", "Isolate (no neighbors)"];
          const swClass = {
            "High-High": "lisa-hh", "Low-Low": "lisa-ll", "High-Low": "lisa-hl",
            "Low-High": "lisa-lh", "Not-Significant": "lisa-ns", "Isolate (no neighbors)": "lisa-ns",
          };
          if (legendEl) {
            legendEl.innerHTML = order
              .filter(c => present[c])
              .map(c => keyBtn(c, `<span class="swatch-lisa ${swClass[c]}" style="background:${FILL[c]}"></span>`, `${FRIENDLY[c]} (${present[c]})`, FRIENDLY[c]))
              .join("");
            wireIso("regions");
          }
          if (legendNoteEl) legendNoteEl.innerHTML = "<b>Regional (admin-1) Moran's I = 0.81</b> (p &asymp; 0.001): risk is strongly spatially clustered; this map is the local breakdown of that. Local Moran's I, FDR-corrected. High-Low and Low-High are the spatial outliers: a region unlike its neighbors.";
          setCount((present["High-High"] || 0) + " High-High &middot; " + (present["Low-Low"] || 0) + " Low-Low &middot; " +
                   ((present["High-Low"] || 0) + (present["Low-High"] || 0)) + " outlier regions");
          setAux("Spatial clusters of subnational risk, and the regions that break from their neighbors.");
          setIntro("Spatial clusters (regions)", "Where high-risk and low-risk regions sit next to each other. A local spatial test (LISA) groups the subnational surface into High-High hot spots, Low-Low cold spots, and outliers that break from their neighbors (High-Low and Low-High); regions with no significant pattern are shown faint. Risk is strongly clustered across regions (Moran's I = 0.81). This is descriptive: it shows where similar scores sit side by side, not why.");
        };
        return lyr;
      });
    }

    // --- LISA per phase, COUNTRY level (2026.11.26) ---
    // Country Local Moran's I on Composite, R and E from data/lisa_country_phases.json, computed by
    // pipeline/.../compute_lisa_phases.py with the published method (queen, 999 permutations, seed 42,
    // BH-FDR 0.05). Regions are composite-only (R and E exist per country), so per-phase clusters are
    // country level. Only FDR-surviving clusters are coloured.
    function buildLisaCountry() {
      return Promise.all([loadScores(), getAtlas(), fetch(rel("data/lisa_country_phases.json")).then(r => r.json())]).then(([scores, atlas, lc]) => {
        const byName = {}; scores.countries.forEach(c => { byName[c.name.toLowerCase()] = c; });
        const recFor = f => { const nm = (f.properties && f.properties.name || "").toLowerCase(); return byName[nm] || (ATLAS_ALIAS[nm] ? byName[ATLAS_ALIAS[nm]] : null); };
        const geo = splitAntimeridian(topojson.feature(atlas, atlas.objects.countries));
        geo.features = geo.features.filter(f => f.properties.name !== "Antarctica");
        const FILL = { ...LISA_COL, "Not-Significant": "#e7e3d9", "Isolate (no neighbors)": "#e7e3d9" };
        const FRIENDLY = {
          "High-High": "High-High (high-risk belt)", "Low-Low": "Low-Low (cold belt)",
          "High-Low": "High-Low (hidden hotspot)", "Low-High": "Low-High (relief pocket)",
          "Not-Significant": "Not significant", "Isolate (no neighbors)": "Isolate (no neighbors)",
        };
        let mode = "composite";
        const cellFor = f => { const rec = recFor(f); const row = rec && lc.countries[rec.iso3]; return row ? row[mode] : null; };
        const keyOf = f => { const c = cellFor(f); return c ? c.c : "none"; };
        const lyr = L.geoJSON(geo, {
          style: f => {
            const k = keyOf(f);
            if (k === "none") { const s = { color: "#cfcabd", weight: 0.2, fillColor: "#e7e3d9", fillOpacity: 0.2 }; return isoKey != null ? fadeStyle(s) : s; }
            const rare = (lc.summary[mode].counts_fdr[k] || 0) <= 12;
            if (isoKey != null && k === isoKey) return { color: "#1a1814", weight: rare ? 2.2 : 0.8, fillColor: FILL[k], fillOpacity: 0.95 };
            const faint = k === "Not-Significant" || k.indexOf("Isolate") === 0;
            const s = { color: "#fff", weight: 0.4, fillColor: FILL[k] || "#e7e3d9", fillOpacity: faint ? 0.5 : 0.9 };
            return isFaded(k) ? fadeStyle(s) : s;
          },
          onEachFeature: (f, l) => {
            l.on("mousemove", e => {
              const rec = recFor(f), c = cellFor(f);
              const nm = displayName(rec ? rec.name : f.properties.name);
              hover(c ? `<b>${nm}</b><br>${PHASE[mode].label} cluster: <span class="v">${FRIENDLY[c.c] || c.c}</span>` +
                        (c.p != null ? `<br><span class="muted">FDR-adjusted p ${c.p < 0.001 ? "&lt; 0.001" : c.p.toFixed(3)}</span>` : "")
                      : `<b>${nm}</b><br><span class="muted">Not in the country cluster analysis (not scored, or no polygon)</span>`, e);
              l.setStyle({ weight: 1.1, color: "#1a1814" }); l.bringToFront();
            });
            l.on("mouseout", () => { hover(null); lyr.resetStyle(l); });
            l.on("click", e => {
              L.DomEvent.stopPropagation(e);
              const rec = recFor(f), c = cellFor(f);
              simplePopup(e.latlng, `<div class="pk-t">${displayName(rec ? rec.name : f.properties.name)}</div><div class="pk-sub">Country clusters &middot; ${PHASE[mode].short}</div>` +
                (c ? `<div class="pk-row">Cluster <span class="v">${FRIENDLY[c.c] || c.c}</span></div>` : `<div class="pk-note">Not part of the country cluster analysis.</div>`));
            });
          },
        });
        lyr._isoRestyle = () => { lyr.resetStyle(); if (isoKey != null) lyr.eachLayer(l => { if (keyOf(l.feature) === isoKey) l.bringToFront(); }); };
        lyr._isoMembers = key => { const out = []; lyr.eachLayer(l => { if (keyOf(l.feature) === key) out.push(l); }); return out; };
        lyr._setMode = m => { mode = m; lyr.resetStyle(); };
        lyr._onShow = () => {
          const sm = lc.summary[mode], cnt = sm.counts_fdr;
          const order = ["High-High", "Low-Low", "High-Low", "Low-High", "Not-Significant", "Isolate (no neighbors)"];
          if (legendEl) {
            legendEl.innerHTML = order.filter(c => cnt[c])
              .map(c => keyBtn(c, `<span class="swatch-lisa" style="background:${FILL[c]}"></span>`, `${FRIENDLY[c]} (${cnt[c]})`, FRIENDLY[c]))
              .join("");
            wireIso("countries");
          }
          if (legendNoteEl) legendNoteEl.innerHTML = `<b>${PHASE[mode].short}, country level: global Moran's I = ${sm.moran_I.toFixed(2)}</b> (p &asymp; ${sm.moran_p}). ` +
            `${sm.n_sig_fdr} of ${sm.n_used - sm.n_isolates} countries with neighbors survive FDR correction (${sm.n_sig_raw} at uncorrected p &lt; 0.05; only the FDR survivors are coloured). ` +
            `Descriptive: clusters show where similar scores sit side by side; they do not validate the index.`;
          setCount(sm.n_sig_fdr + " of " + (sm.n_used - sm.n_isolates) + " countries in a cluster after FDR");
          setAux("Country clusters on one phase at a time. Regions are composite only: R and E exist per country.");
          setIntro("Spatial clusters (countries)", "The same clustering test run on country scores for " + PHASE[mode].short + ": High-High hot spots, Low-Low cold spots and outliers among neighboring countries. Only clusters that survive correction for multiple testing (FDR) are counted. It is descriptive: it shows where similar scores sit side by side, and it does not validate the index. Switch between Composite, Recruitment and Exploitation to see how the clusters change; regions are composite only.");
        };
        return lyr;
      });
    }

    // the clusters layer holds both: regional composite (published) and country clusters per phase
    function buildLisaAll() {
      return Promise.all([buildLisa(), buildLisaCountry()]).then(([reg, ctry]) => {
        const g = L.layerGroup([reg]);
        let active = reg;
        g._isoRestyle = () => active._isoRestyle();
        g._isoMembers = k => active._isoMembers(k);
        g._onShow = () => active._onShow();
        g._setLisaMode = m => {
          const next = m === "regional" ? reg : ctry;
          if (next === ctry) ctry._setMode(m);
          if (next !== active) { g.removeLayer(active); g.addLayer(next); active = next; }
          next.resetStyle(); next._onShow();
        };
        return g;
      });
    }

    const BUILDERS = {
      composite: buildComposite, subnational: buildSubnational,
      corridors: buildCorridors, monetization: buildMonetization, lisa: buildLisaAll,
    };

    // (2026.11.26, item 26) loading / failed states: the last map stays, dimmed, under a small
    // paper card; the card names the layer and repeats its own sub-line (the count) from the button.
    let stEl = null, pending = null, framedOnce = false;
    function stateCard(title, sub) {
      if (!stEl) {
        stEl = document.createElement("div");
        stEl.className = "st-over";
        stEl.setAttribute("role", "status");
        stEl.setAttribute("aria-live", "polite");
        el.appendChild(stEl);
      }
      if (!title) { stEl.hidden = true; el.classList.remove("is-loading"); return; }
      stEl.innerHTML = `<div class="st-msg"><b>${title}</b>${sub ? `<span>${sub}</span>` : ""}</div>`;
      stEl.hidden = false;
    }
    const layerName = name => {
      const b = layersEl && layersEl.querySelector(`button[data-layer="${name}"]`);
      if (!b) return { title: "layer", sub: "" };
      const subEl = b.querySelector(".lbl-sub");
      const title = [...b.childNodes].filter(n => n.nodeType === 3).map(n => n.nodeValue).join("").trim();
      return { title: title.charAt(0).toLowerCase() + title.slice(1), sub: subEl ? subEl.innerHTML : "" };
    };
    function show(name) {
      clearIso(true);
      map.closePopup(); hover(null);
      const swatch = () => { if (pageEl) pageEl.classList.remove("on-dark"); }; // always light base
      swatch();
      pending = name;
      const place = lyr => {
        built[name] = lyr;
        if (pending !== name) return;      // a later click won; keep this layer for next time
        if (current && built[current] && current !== name) map.removeLayer(built[current]);
        current = name;
        stateCard(null);
        map.closePopup(); hover(null);     // nothing from the old layer outlives the switch
        if (lyr.resetStyle) lyr.resetStyle(); else if (lyr.eachLayer) lyr.eachLayer(s => { if (s.resetStyle) s.resetStyle(); });
        map.addLayer(lyr);
        if (lyr._onShow) lyr._onShow();
        if (!framedOnce) { framedOnce = true; reframe(); }   // the cards now have their real size (no-op once the reader has moved the map)
        if (layersEl) layersEl.querySelectorAll("button[data-layer]").forEach(b =>
          b.setAttribute("aria-pressed", b.getAttribute("data-layer") === name ? "true" : "false"));
        syncPhaseUi();
      };
      if (built[name]) { place(built[name]); return; }
      // loading state: keep the last map, dim it, say what is coming
      const ln = layerName(name);
      if (current) el.classList.add("is-loading");
      stateCard("Loading the " + ln.title, ln.sub);
      BUILDERS[name]().then(place).catch(err => {
        if (pending !== name) return;
        el.classList.remove("is-loading");
        stateCard("The " + ln.title + " could not load", current ? "The layer underneath is still current." : "Try reloading the page.");
        if (layersEl) layersEl.querySelectorAll("button[data-layer]").forEach(b =>
          b.setAttribute("aria-pressed", b.getAttribute("data-layer") === current ? "true" : "false"));
        console.error("explore layer " + name, err);
      });
    }

    if (layersEl) layersEl.querySelectorAll("button[data-layer]").forEach(b =>
      b.addEventListener("click", () => show(b.getAttribute("data-layer"))));

    // phase switch: drives the country layer (Composite / R / E) and the clusters layer
    // (Regions = published regional composite clusters, or country clusters on Composite / R / E)
    let lisaMode = "regional";
    // one-line definition of the phase on screen, with the full definition behind (i)
    // (wording reused from methodology and framework; 2026.11.26)
    const phaseDefEl = $("phaseDefEl");
    const PHASE_DEF = {
      composite: ["Composite: the published score, the geometric mean of R and E.",
        "The published score: the geometric mean of Recruitment (R) and Exploitation (E). This is the number a country is ranked by. Monetization, the financial conditions under which proceeds can be hidden, is mapped as a separate lens and stays outside the score."],
      R: ["Recruitment: the vulnerability that exposes populations to recruitment.",
        "Recruitment (R) captures the vulnerability that exposes populations to recruitment: economic precarity, displacement, and gaps in legal protection."],
      E: ["Exploitation: the conditions under which exploitation can run unchecked.",
        "Exploitation (E) captures the conditions under which exploitation can run unchecked: weak enforcement, high-risk sectors, and constraints on a worker\u2019s ability to leave."],
      regional: ["Regions: hot and cold spots on the admin-1 regional surface.",
        "Clusters on the admin-1 regional surface (about 1,450 regions in 79 countries). The statistic detects geographic clustering of a structural-risk level, not the movement of people along a route."],
    };
    if (phaseDefEl) {
      const btn = phaseDefEl.querySelector(".ml-def-i"), full = phaseDefEl.querySelector(".ml-def-full");
      if (btn && full) btn.addEventListener("click", () => {
        const open = btn.getAttribute("aria-expanded") !== "true";
        btn.setAttribute("aria-expanded", open ? "true" : "false");
        full.hidden = !open;
      });
    }
    function syncPhaseUi() {
      const onCountry = current === "composite", onLisa = current === "lisa";
      const sel = onLisa ? lisaMode : phase;
      if (phaseDefEl) {
        const d = PHASE_DEF[sel] || PHASE_DEF.composite;
        phaseDefEl.hidden = !(onCountry || onLisa);
        const line = phaseDefEl.querySelector(".ml-def-line"), full = phaseDefEl.querySelector(".ml-def-full");
        // the (i) stays on the sentence's last line: the last word and the button never break apart
        const last = phaseDefEl.querySelector(".ml-def-last"), cut = d[0].lastIndexOf(" ");
        if (line) line.textContent = last && cut > 0 ? d[0].slice(0, cut + 1) : d[0];
        if (last) last.textContent = cut > 0 ? d[0].slice(cut + 1) : "";
        if (full) full.textContent = d[1];
      }
      if (phaseEl) {
        phaseEl.hidden = !(onCountry || onLisa);
        phaseEl.classList.toggle("has-regions", onLisa);
        phaseEl.setAttribute("aria-label", onLisa ? "Clusters computed on" : "Score shown on the country map");
        phaseEl.querySelectorAll("button[data-phase]").forEach(b => {
          const p = b.getAttribute("data-phase");
          if (p === "regional") b.hidden = !onLisa;
          b.setAttribute("aria-pressed", p === sel ? "true" : "false");
        });
      }
    }
    if (phaseEl) phaseEl.querySelectorAll("button[data-phase]").forEach(b =>
      b.addEventListener("click", () => {
        const p = b.getAttribute("data-phase");
        if (current === "lisa") {
          if (p === lisaMode) return;
          clearIso(true); map.closePopup(); hover(null);
          lisaMode = p;
          if (built.lisa && built.lisa._setLisaMode) built.lisa._setLisaMode(p);
        } else {
          if (p === phase || p === "regional") return;
          phase = p;
          if (current === "composite" && built.composite && built.composite._setPhase) built.composite._setPhase();
        }
        syncPhaseUi();
      }));

    // honest invalidation after layout settles (overlays float over the map)
    setTimeout(() => map.invalidateSize(), 60);
    window.addEventListener("resize", () => map.invalidateSize());

    show("composite");
  }

  // ---- Limitations & sources: numbered references + folding sources tray (2026.11.26, item 20) ----
  // Data = the datasets behind data/indicators.json (deduplicated) plus the two non-indicator data
  // sources the page names; Literature = the framework works the methodology rests on. Superscripts
  // in the prose carry data-ref keys; numbers are assigned here so prose and tray never drift.
  const EXTRA_DATA = [
    { k: "ipums", org: "IPUMS", name: "IPUMS-International census and survey microdata", href: "https://international.ipums.org/international/" },
    { k: "gsi", org: "Walk Free", name: "Global Slavery Index 2023", href: "https://www.walkfree.org/global-slavery-index/" },
  ];
  const TRAY_LIT = ["cohen79", "oecd08", "hdr10"];
  function sourcesTray() {
    const tray = document.getElementById("src-tray");
    if (!tray) return;
    const path = (location.pathname.includes("/pages/") ? "../" : "") + "data/indicators.json";
    fetch(path).then(r => { if (!r.ok) throw 0; return r.json(); }).then(D => {
      const used = new Set();
      D.signals.forEach(s => DATASETS.forEach(d => { if (d.m.test(s.source || "")) used.add(d.k); }));
      const data = DATASETS.filter(d => used.has(d.k)).concat(EXTRA_DATA);
      const num = {}; let n = 0;
      data.forEach(d => { num[d.k] = ++n; });
      TRAY_LIT.forEach(k => { num[k] = ++n; });
      const ext = (href, label) => href ? ` <a class="ref-a" href="${href}" target="_blank" rel="noopener" aria-label="${label} (new tab)">${label}<i class="bi bi-box-arrow-up-right" aria-hidden="true"></i></a>` : "";
      const row = (k, icon, label, body) =>
        `<li id="ref-${k}"><b>${num[k]}</b><i class="bi ${icon} ty" aria-hidden="true"></i><span>${body}</span><small>${label}</small></li>`;
      const dataRows = data.map(d => row(d.k, "bi-database", "data", `<b>${d.org}</b>. <i>${d.name}</i>.${ext(d.href, "Source")}`)).join("");
      const litRows = TRAY_LIT.map(k => row(k, LIT_ICON[LIT[k].ty], LIT[k].ty, litText(LIT[k]))).join("");
      tray.querySelector(".twell").innerHTML =
        `<p class="grp">Data</p><ol class="reflist">${dataRows}</ol><p class="grp">Literature</p><ol class="reflist">${litRows}</ol>`;
      tray.querySelector(".tray-n").textContent = n + " sources";
      tray.hidden = false;
      // superscripts: a comma list of keys, or @data for the whole data group (shown as a range)
      document.querySelectorAll("sup.m[data-ref]").forEach(sup => {
        const spec = sup.getAttribute("data-ref");
        const keys = spec === "@data" ? data.map(d => d.k) : spec.split(",").filter(k => num[k]);
        if (!keys.length) { sup.remove(); return; }
        const ns = keys.map(k => num[k]);
        const contiguous = ns.length > 2 && ns.every((v, i) => !i || v === ns[i - 1] + 1);
        const txt = contiguous ? `${ns[0]}–${ns[ns.length - 1]}` : ns.join(",");
        sup.innerHTML = `<a class="sup-a" href="#ref-${keys[0]}" aria-label="Source ${txt}">${txt}</a>`;
        sup.querySelector("a").addEventListener("click", (e) => {
          e.preventDefault();
          tray.open = true;
          const li = document.getElementById("ref-" + keys[0]);
          li.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
          keys.forEach(k => { const el = document.getElementById("ref-" + k); el.classList.remove("hit"); void el.offsetWidth; el.classList.add("hit"); });
        });
      });
    }).catch(() => { document.querySelectorAll("sup.m[data-ref]").forEach(s => s.remove()); });
  }
  document.addEventListener("DOMContentLoaded", sourcesTray);

  // ---- indicators table Source column: monogram + plain text + home link (item 21) ----
  function sourceCell(src, prefix) {
    const d = datasetOf(src);
    const initial = ((d ? d.org : src) || "?").replace(/^[^A-Za-z]+/, "").charAt(0).toUpperCase();
    const link = d && d.href ? ` <a class="src-home" href="${d.href}" target="_blank" rel="noopener" aria-label="${d.org} ${d.name.replace(/<[^>]+>/g, "")} home page (new tab)"><i class="bi bi-box-arrow-up-right" aria-hidden="true"></i></a>` : "";
    return `<span class="src-cell"><span class="mono-l" aria-hidden="true">${initial}</span><small>${prefix || ""}${src}${link}</small></span>`;
  }

  // ---- public API ----
  window.FLSRI = {
    RAMP, injectChrome, loadScores, loadDomains, compositeMap, subnationalMap, exploreMap,
    renderCountryPanel, renderDomainCircles, buildPicker, fillMeta, fillTopBottom, buildRankings,
    initSimulation, buildSimulator, buildInterventionReadout, tierOf, fmt,
    LIT, LIT_ICON, litText, DATASETS, datasetOf, sourceCell,
  };

  // ---- small presentation touches shared by every page (2026.11.26 refinements) ----
  // range sliders fill up to the thumb: --p is the thumb position as a percentage
  function syncRange(el) {
    const min = Number(el.min || 0), max = Number(el.max || 100), v = Number(el.value);
    el.style.setProperty("--p", (max > min ? ((v - min) / (max - min)) * 100 : 0) + "%");
  }
  function syncRanges(root) { (root || document).querySelectorAll('input[type="range"]').forEach(syncRange); }
  document.addEventListener("input", (e) => { if (e.target && e.target.type === "range") syncRange(e.target); });

  function decorate() {
    syncRanges();
    // phase rows: move "(8 domains)" out of the summary text into a small tag on the right
    document.querySelectorAll("details.why > summary").forEach((sm) => {
      if (sm.querySelector(".count")) return;
      const t = sm.lastChild;
      if (!t || t.nodeType !== 3) return;
      const m = t.nodeValue.match(/^(.*?)\s*\((\d+ domains?)\)(.*)$/);
      if (!m) return;
      t.nodeValue = m[1] + m[3];
      const tag = document.createElement("span");
      tag.className = "count"; tag.textContent = m[2];
      sm.appendChild(tag);
    });
    // prose links get a small trailing icon: arrow for site links, box-arrow for external ones
    document.querySelectorAll("main :is(p, li, small, dd, figcaption) a[href]:not([class])").forEach((a) => {
      if (a.closest(".leaflet-container, .offer, .btn, nav, .home-findings")) return;
      const ext = /^https?:/i.test(a.getAttribute("href")) && a.host !== location.host;
      a.classList.add(ext ? "ln-ext" : "ln-int");
      // the icon replaces a typed trailing arrow
      const last = a.lastChild;
      if (!ext && last && last.nodeType === 3) last.nodeValue = last.nodeValue.replace(/\s*\u2192\s*$/, "");
    });
  }

  document.addEventListener("DOMContentLoaded", () => { injectChrome(); decorate(); });
})();

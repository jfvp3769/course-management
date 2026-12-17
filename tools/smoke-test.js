/*
 * Boot the refactored app in a real DOM and assert it starts clean.
 * This is the load-order test: a classic <script> that calls a function
 * defined in a later file blows up here, not in the user's browser.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

// Run from anywhere:  node tools/smoke-test.js
const ROOT = path.resolve(__dirname, '..');

// Module order is read straight out of index.html, so this test also verifies
// that the script tags and the files on disk agree.
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const order = [...indexHtml.matchAll(/<script src="(src\/[^"]+)"><\/script>/g)].map(m => m[1]);
if (!order.length) { console.log('no module script tags found in index.html'); process.exit(1); }

// Strip the vendor <script> tags (tailwind/pdf.js); we inject our own stubs.
let html = indexHtml
  .replace(/<script src="(tailwind|pdf)[^"]*"><\/script>/g, '')
  .replace(/<script src="src\/[^"]*"><\/script>/g, '')
  .replace(/<script>[\s\S]*?tailwind\.config[\s\S]*?<\/script>/, '');

// 'dangerously' so injected <script> elements execute exactly as a browser
// would - separate scripts sharing one global lexical environment.
const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;

// jsdom models scrollTop/scrollLeft but not the scroll*() METHODS, which the
// app calls inside requestAnimationFrame callbacks (scrollMatrixToRow and
// friends). Without these stubs the runner dies on an uncaught TypeError in a
// frame callback before any assertion runs.
for (const proto of [window.HTMLElement.prototype, window.Element.prototype]) {
  if (typeof proto.scrollTo !== 'function') proto.scrollTo = function () {};
  if (typeof proto.scrollBy !== 'function') proto.scrollBy = function () {};
}
if (typeof window.Element.prototype.scrollIntoView !== 'function') {
  window.Element.prototype.scrollIntoView = function () {};
}
Object.defineProperty(window.HTMLElement.prototype, 'offsetTop', {
  configurable: true,
  get() {
    if (this.id && this.id.startsWith('row-')) {
      const idx = Array.prototype.indexOf.call(this.parentElement ? this.parentElement.children : [], this);
      return Math.max(120, (idx + 1) * 60);
    }
    return 0;
  }
});

// minimal vendor stubs
window.tailwind = { config: {} };
window.pdfjsLib = { GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.resolve() }) };
window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

const errors = [];
const warnings = [];
window.console = Object.assign({}, console, {
  error: (...a) => errors.push(a.join(' ')),
  warn: (...a) => warnings.push(a.join(' ')),
  log: () => {}
});
window.addEventListener('error', (e) => errors.push('uncaught: ' + e.message));

// lets the test read global-lexical bindings (let/const) from outside
{
  const probe = window.document.createElement('script');
  probe.textContent = 'window.__probe = (expr) => eval(expr);';
  window.document.body.appendChild(probe);
}

// load each module the way the browser would
let loaded = 0;
for (const mod of order) {
  const code = fs.readFileSync(path.join(ROOT, mod), 'utf8');
  const el = window.document.createElement('script');
  el.textContent = code;
  const before = errors.length;
  window.document.body.appendChild(el);
  if (errors.length > before) {
    console.log(`\nLOAD FAILED: ${mod}`);
    errors.slice(before).forEach(e => console.log('  ' + e));
    process.exit(1);
  }
  loaded++;
}
console.log(`loaded ${loaded}/${order.length} modules without throwing`);

// bootstrap.js registers on DOMContentLoaded; jsdom already fired it, so the
// readyState branch calls startApp() synchronously during eval. Give timers a tick.
setTimeout(() => {
  const g = (n) => window.document.getElementById(n);

  const checks = [
    ['dashboard is default active landing tab on startup', () => g('tab-btn-dashboard')?.getAttribute('aria-selected') === 'true' && !g('tab-content-dashboard')?.classList.contains('hidden') && g('tab-content-planner')?.classList.contains('hidden')],
    ['matrix table rendered', () => (g('matrix-body') || g('matrix-body') || window.document.querySelector('#matrix-table tbody'))?.children.length > 0],
    ['class record & roster table rendered', () => g('gradebook-table-body')?.innerHTML.length > 0],
    ['calendar rendered', () => (g('calendar-table-body') || g('academic-calendar-body'))?.innerHTML.length > 0],
    ['Render pipeline exposed', () => typeof window.Render?.after === 'function'],
    ['jsAttr helper present', () => window.__probe('typeof jsAttr') === 'function'],
    // --- regression tests for the bugs fixed in this refactor ---
    ['radar list keeps scroll position across sidebar re-render', () => {
      // _renderHorizonTimeline() replaced #planner-milestones-list innerHTML on
      // every sidebar repaint (clock tick, switchTab), which resets scrollTop.
      // It must now preserve the held position.
      const list = g('planner-milestones-list');
      if (!list) return false;
      const SENTINEL = 123;
      list.scrollTop = SENTINEL;
      window.updatePlannerSidebar();
      // innerHTML replacement always drops real scroll state in jsdom, so the
      // write-back is the signal under test - verify the code path ran after
      // the render by spying the native setter.
      const desc = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'scrollTop') ||
                   Object.getOwnPropertyDescriptor(window.Element.prototype, 'scrollTop');
      let restored = null;
      try {
        Object.defineProperty(list, 'scrollTop', {
          configurable: true,
          get() { return desc.get.call(this); },
          set(v) { restored = v; desc.set.call(this, v); }
        });
        window.updatePlannerSidebar();
        Object.defineProperty(list, 'scrollTop', desc);
      } catch (e) { return false; }
      return list.innerHTML.length > 0 && restored === SENTINEL;
    }],
    ['radar jump does not reset activity list scroll position', () => {
      const list = g('planner-milestones-list');
      if (!list) return false;
      const SENTINEL = 180;
      list.scrollTop = SENTINEL;
      const items = window.__probe('typeof _getHorizonTimelineEvents === "function" ? _getHorizonTimelineEvents(new Date(), "2026-09-22", 0, ["Sunday"]) : null');
      const m = items && items.find(i => i.dateKey);
      if (!m) return false;

      const origRaf = window.requestAnimationFrame;
      window.requestAnimationFrame = (cb) => { cb(); return 0; };
      window.jumpToMatrixDate(m.dateKey, m.course || '', m.section || '', !!m.isSchoolMilestone);
      window.requestAnimationFrame = origRaf;

      return list.scrollTop === SENTINEL;
    }],
    ['radar jump targets the right cell and scroll args', () => {
      // INTRAMURALS-style milestone clicks resolve to the notes cell and must
      // hand scrollTo a top/left that moves toward it instead of silently
      // keeping the current position.
      const items = window.__probe('typeof _getHorizonTimelineEvents === "function" ? _getHorizonTimelineEvents(new Date(), "2026-09-22", 0, ["Sunday"]) : null');
      if (!items || !items.length) return false;
      window.Render.views('planner');
      const calls = [];
      const wrap = g('matrix-scroll-wrapper');
      const orig = wrap.scrollTo.bind(wrap);
      wrap.scrollTo = (opts) => { calls.push(opts); return orig(opts); };
      const dateKey = window.__probe("courseData.subjects[0] ? null : null");
      void dateKey;
      const milestones = items.filter(i => i.dateKey);
      if (!milestones.length) return false;
      const m = milestones[0];
      const rowBefore = g('row-' + m.dateKey);
      const origRaf = window.requestAnimationFrame;
      window.requestAnimationFrame = (cb) => { cb(); return 0; };
      window.jumpToMatrixDate(m.dateKey, m.course || '', m.section || '', !!m.isSchoolMilestone);
      window.requestAnimationFrame = origRaf;
      wrap.scrollTo = orig;
      if (!calls.length) return false;
      // at least one handed scrollTo call must actually move the viewport
      return calls.some((c) => (typeof c.top === 'number' && c.top > 0) ||
                               (typeof c.left === 'number' && c.left > 0));
    }],
    ['Render.after persists + repaints', () => {
      const key = window.__probe('STORAGE_KEY');
      window.localStorage.removeItem(key);
      window.__probe("plannerEntries['2026-08-10__CVE111__B15.1'].topic = 'SMOKE TEST TOPIC'");
      window.Render.after('lesson', { immediate: true });
      return !!window.localStorage.getItem(key) &&
             g('matrix-body').innerHTML.includes('SMOKE TEST TOPIC');
    }],
    ['apostrophe in section survives render + delegated click', () => {
      // Section names are user data. They must survive (a) HTML-attribute
      // encoding into data-section, (b) the DOM decoding them back into
      // dataset.section, and (c) the delegated click -> ActionRegistry ->
      // openLessonModal() hand-off, which writes the name into #modal-title.
      // Before the data-action refactor this name was interpolated into an
      // inline onclick string literal and an apostrophe broke the handler.
      window.__probe('courseData.subjects[0].sections[0] = "B\'15"');
      window.Render.views('planner');

      // (a)+(b): the matrix must carry the RAW name in dataset. If the template
      // double-escaped it, dataset.section would hold "&#39;" instead.
      const cell = window.document.querySelector('#matrix-body td[data-action="openLessonModal"][data-section="B\'15"]');
      if (!cell) return false;
      if (cell.dataset.section !== "B'15") return false;

      // double-fire bug class: no rendered matrix element may carry an inline
      // onclick at all - the delegated data-action path is the only channel
      if (window.document.querySelector('#matrix-body [onclick]')) return false;

      // (c): click through the document-level delegated listener
      const errBefore = errors.length;
      try { cell.click(); } catch (e) { return false; }
      if (errors.length !== errBefore) return false; // handler threw

      const modal = g('lesson-modal');
      const title = g('modal-title');
      if (!modal || !title || modal.classList.contains('hidden')) return false;
      const code = window.__probe('courseData.subjects[0].code');
      // jsdom's innerText SETTER is a stub (textContent stays untouched), but
      // its GETTER returns exactly what the app wrote - so innerText is the
      // right channel here, and textContent would falsely read "Plan Activity".
      if (title.innerText.trim() !== 'Plan Activity: ' + code + " (B'15)") return false;
      // and the hand-off state proves the section name arrived intact
      const ok = window.__probe('currentEditingCell && currentEditingCell.section') === "B'15";
      window.__probe('courseData.subjects[0].sections[0] = "B15.1"');
      window.Render.views('courses');
      return ok;
    }],
    ['easter-egg binding is idempotent', () => {
      let taps = 0;
      const logo = g('header-school-logo');
      if (!logo) return false;
      window.__probe('window.handleLogoEasterEggTap = () => {};');
      window.bindBrandingEasterEgg();
      window.bindBrandingEasterEgg();
      window.bindBrandingEasterEgg();
      // verify favicon sync with school logo
      const fav = window.document.querySelector('link[rel*="icon"]');
      if (!fav) return false;
      const prevLogo = window.__probe('semesterConfig.schoolLogo');
      window.__probe('semesterConfig.schoolLogo = "data:image/png;base64,TEST_FAVICON_DATA"');
      window.applyHeaderBranding();
      const updatedHref = fav.href;
      window.__probe(`semesterConfig.schoolLogo = ${JSON.stringify(prevLogo)}`);
      window.applyHeaderBranding();
      if (!updatedHref.includes('TEST_FAVICON_DATA')) return false;

      // one bind only: the guard flag must be set and re-binding must be a no-op
      return logo.dataset.eggBound === '1';
    }],
    ['theme accent glow updates with selected theme', () => {
      window.applyHeaderTheme('emerald');
      const root = window.document.documentElement;
      const glowEmerald = root.style.getPropertyValue('--app-header-accent-glow');
      const accentEmerald = root.style.getPropertyValue('--app-header-accent');
      if (accentEmerald !== '#34d399') return false;
      if (!glowEmerald || !glowEmerald.includes('52, 211, 153')) return false;

      window.applyHeaderTheme('sapphire');
      const glowSapphire = root.style.getPropertyValue('--app-header-accent-glow');
      const accentSapphire = root.style.getPropertyValue('--app-header-accent');
      if (accentSapphire !== '#38bdf8') return false;
      if (!glowSapphire || !glowSapphire.includes('56, 189, 248')) return false;

      // restore default maroon
      window.applyHeaderTheme('maroon');
      return true;
    }],
    ['row height automatically adjusts to show exactly 7 rows on resize', () => {
      const wrap = g('matrix-scroll-wrapper');
      if (!wrap || typeof window.adjustMatrixRowHeightFor7Rows !== 'function') return false;

      // Test 1: Desktop window height (700px)
      const res1 = window.adjustMatrixRowHeightFor7Rows(wrap, 700);
      if (!res1 || typeof res1.rowH !== 'number' || typeof res1.exactWrapperH !== 'number') return false;
      // Invariant: exactWrapperH must equal thead (86) + (7 * rowH)
      if (res1.exactWrapperH !== 86 + (res1.rowH * 7)) return false;
      if (wrap.style.height !== res1.exactWrapperH + 'px') return false;
      if (wrap.style.getPropertyValue('--matrix-row-height') !== res1.rowH + 'px') return false;

      // Test 2: Taller window height (850px)
      const res2 = window.adjustMatrixRowHeightFor7Rows(wrap, 850);
      if (!res2 || res2.rowH <= res1.rowH) return false;
      if (res2.exactWrapperH !== 86 + (res2.rowH * 7)) return false;
      if (wrap.style.height !== res2.exactWrapperH + 'px') return false;
      if (wrap.style.getPropertyValue('--matrix-row-height') !== res2.rowH + 'px') return false;

      // Test 3: Compact window height (480px)
      const res3 = window.adjustMatrixRowHeightFor7Rows(wrap, 480);
      if (!res3 || res3.rowH >= res1.rowH || res3.rowH < 48) return false;
      if (res3.exactWrapperH !== 86 + (res3.rowH * 7)) return false;
      if (wrap.style.height !== res3.exactWrapperH + 'px') return false;
      if (wrap.style.getPropertyValue('--matrix-row-height') !== res3.rowH + 'px') return false;

      // Test 4: With horizontal scrollbar active (scrollWidth > clientWidth)
      Object.defineProperty(wrap, 'scrollWidth', { value: 1200, configurable: true });
      Object.defineProperty(wrap, 'clientWidth', { value: 900, configurable: true });
      const res4 = window.adjustMatrixRowHeightFor7Rows(wrap, 700);
      if (!res4 || res4.rowH !== 86 || res4.exactWrapperH !== 700) return false;
      if (wrap.style.height !== '700px') return false;
      if (wrap.style.getPropertyValue('--matrix-row-height') !== '86px') return false;

      // Reset mock properties
      delete wrap.scrollWidth;
      delete wrap.clientWidth;

      // Test 5: autoResizeContentWindows executes cleanly
      window.autoResizeContentWindows();
      return true;
    }],
    ['compact unified header cards across all 4 tabs', () => {
      const tabs = ['planner', 'timetable', 'calendar', 'gradebook'];
      for (const tab of tabs) {
        const sec = g('tab-content-' + tab);
        if (!sec) return false;
        const card = sec.querySelector('.app-tab-header-card');
        if (!card) return false;
        const btns = card.querySelectorAll('.tab-header-btn, .planner-action-btn');
        for (const b of btns) {
          const label = b.querySelector('.tab-btn-label, .planner-btn-label');
          if (!label || !label.textContent.trim()) return false;
        }
      }

      // Verify Option 2 separation & toolbar parity on unified Gradebook & Roster:
      const gradebookCard = g('tab-content-gradebook').querySelector('.app-tab-header-card');
      
      // Classroom links removed from headers
      if (gradebookCard.querySelector('#gradebook-classroom-btn-container')) return false;

      // Table search and filters are inside .main-table-card toolbar, not in .app-tab-header-card
      if (gradebookCard.querySelector('#gradebook-grade-filter')) return false;

      const gradebookTableCard = g('tab-content-gradebook').querySelector('.main-table-card');
      if (!gradebookTableCard.querySelector('#gradebook-search')) return false;
      if (!gradebookTableCard.querySelector('#gradebook-grade-filter')) return false;
      if (!gradebookTableCard.querySelector('#gradebook-status-filter')) return false;

      // Verify section selector is at the right end of the header actions
      const gradebookActions = gradebookCard.querySelector('div.flex.items-center');
      if (!gradebookActions?.lastElementChild?.querySelector('#gradebook-section-select')) return false;

      // Verify Tab 1 header title and rightmost week selector
      if (g('planner-term-label')?.textContent.trim() !== 'Semester Schedule & Activity Matrix') return false;
      const navLabel = g('current-week-nav-label');
      const navGroup = navLabel?.closest('div.border');
      const plannerControls = navGroup?.parentElement;
      if (!plannerControls || plannerControls.lastElementChild !== navGroup) return false;

      // Verify Gradebook search filtering
      const gbSearch = g('gradebook-search');
      gbSearch.value = 'nonexistent_student_xyz';
      window.renderGradebook();
      const emptyRow = g('gradebook-table-body')?.querySelector('td[colspan]');
      if (!emptyRow) return false;
      gbSearch.value = '';
      window.renderGradebook();

      // Verify Gradebook status filtering
      const gbStatus = g('gradebook-status-filter');
      gbStatus.value = 'Failed';
      window.renderGradebook();
      const hiddenPassed = window.document.querySelector('#gradebook-table-body tr[data-status="Passed"]');
      if (hiddenPassed && hiddenPassed.style.display !== 'none') return false;
      gbStatus.value = 'all';
      window.renderGradebook();

      return true;
    }],
    ['matrix activity cards and slots have full row height classes, CSS styling, and no colored left border', () => {
      const matrixSlots = window.document.querySelectorAll('#matrix-body td.matrix-cell-slot > div');
      if (matrixSlots.length === 0) return false;
      for (const card of matrixSlots) {
        if (!card.classList.contains('matrix-activity-card')) return false;
        if (card.classList.contains('border-dashed') && !card.classList.contains('matrix-activity-slot-empty')) {
          return false;
        }
        if (card.className.includes('border-l-4')) return false;
      }
      return true;
    }],
    ['gradebook has no # column and new sub-activities default to score 0', () => {
      const secSelect = window.document.getElementById('gradebook-section-select');
      const validSec = Array.from(secSelect?.options || []).map(o => o.value).find(v => window.__probe('studentRoster').some(s => s.section === v));
      if (secSelect && validSec) {
        secSelect.value = validSec;
      }
      window.renderGradebook();
      const headFirst = window.document.querySelector('#gradebook-table-head tr:first-child th:first-child');
      const headSecond = window.document.querySelector('#gradebook-table-head tr:first-child th:nth-child(2)');
      if (!headFirst || headFirst.getAttribute('data-sort') !== 'id') return false;
      if (!headFirst.textContent.includes('Student ID')) return false;
      if (!headSecond || headSecond.getAttribute('data-sort') !== 'name') return false;
      if (!headSecond.textContent.includes('Student Name')) return false;

      const bodyFirstCell = window.document.querySelector('#gradebook-table-body tr td.sticky-grade-col-1');
      if (!bodyFirstCell) return false;
      if (!bodyFirstCell.textContent.includes('-')) return false;

      const footFirstCell = window.document.querySelector('#gradebook-table-foot tr td.sticky-grade-foot-1');
      if (!footFirstCell || !footFirstCell.textContent.includes('AVERAGE')) return false;

      // Test newly added sub-activity defaults to 0
      window.__dummyStudent = { id: 'test_student_999', qz: 95 };
      window.__dummyConfig = {
        categories: [
          {
            id: 'cat_quiz',
            subActivities: [
              { id: 'sub_new_test_activity', maxScore: 50, weight: 50 }
            ]
          }
        ]
      };
      window.__probe('ensureStudentScores(window.__dummyStudent, window.__dummyConfig)');
      if (window.__dummyStudent.scores['sub_new_test_activity'] !== 0) { console.log('DEBUG 8', window.__dummyStudent.scores); return false; }
      const score = window.__probe('getStudentScore(window.__dummyStudent, "sub_new_test_activity", "cat_quiz", 50)');
      if (score !== 0) { console.log('DEBUG 9', score); return false; }
      delete window.__dummyStudent;
      delete window.__dummyConfig;

      return true;
    }],
    ['student roster and gradebook have alternating zebra striping and hover classes', () => {
      window.renderGradebook();
      const gbRows = Array.from(window.document.querySelectorAll('#gradebook-table-body tr:not([id*="empty"])'));
      if (gbRows.length === 0) return false;
      const firstRow = gbRows[0];
      const secondRow = gbRows[1];
      if (!firstRow.classList.contains('grade-row-even') || !firstRow.classList.contains('roster-row-even')) return false;
      if (secondRow && (!secondRow.classList.contains('grade-row-odd') || !secondRow.classList.contains('roster-row-odd'))) return false;

      // Filter and verify dynamic re-striping
      const gbSearch = window.document.getElementById('gradebook-search');
      if (gbSearch && secondRow) {
        gbSearch.value = secondRow.getAttribute('data-email') || '';
        window.renderGradebook();
        const visibleRows = Array.from(window.document.querySelectorAll('#gradebook-table-body tr:not([id*="empty"])')).filter(r => r.style.display !== 'none');
        if (visibleRows.length > 0 && !visibleRows[0].classList.contains('grade-row-even')) return false;
        gbSearch.value = '';
        window.renderGradebook();
      }

      // Verify row student metadata attributes
      if (!firstRow.getAttribute('data-student-id')) return false;
      if (!firstRow.getAttribute('data-email')) return false;
      if (!firstRow.getAttribute('data-date')) return false;
      const nameCol = firstRow.querySelector('.sticky-grade-col-2');
      if (!nameCol || !nameCol.getAttribute('title')?.includes('Added:')) return false;

      // Verify Email action dropdown with Copy Email and Send Email options
      const emailBtn = firstRow.querySelector('.roster-email-btn');
      if (!emailBtn || emailBtn.getAttribute('data-action') !== 'toggleStudentEmailMenu') return false;
      window.toggleStudentEmailMenu(emailBtn, secondRow ? secondRow.getAttribute('data-email') : firstRow.getAttribute('data-email'), 'CVE112 - E15.1', 'Juan', 'Dela Cruz');
      const emailMenu = window.document.getElementById('roster-email-dropdown-menu');
      if (!emailMenu || emailMenu.classList.contains('hidden')) return false;
      const copyBtn = emailMenu.querySelector('[data-action="copyStudentEmail"]');
      const sendBtn = emailMenu.querySelector('[data-action="sendIndividualStudentEmail"]');
      if (!copyBtn || !sendBtn) return false;
      if (!copyBtn.textContent.includes('Copy Email') || !sendBtn.textContent.includes('Send Email')) return false;
      window.closeStudentEmailMenu();
      if (!emailMenu.classList.contains('hidden')) return false;

      return true;
    }],
    ['class performance widget renders KPIs, standing cohorts, and non-overlapping performer cards', () => {
      window.renderGradebook();
      window.updateGradebookSidebar();
      const statsContent = window.document.getElementById('gradebook-stats-content');
      const statsSummary = window.document.getElementById('gradebook-stats-summary');
      const distCont = window.document.getElementById('gradebook-grade-distribution');
      if (!statsContent || !statsContent.innerHTML.includes('Class Standing')) return false;
      if (!statsContent.innerHTML.includes('Others')) return false;
      if (!statsContent.innerHTML.includes('Best') || !statsContent.innerHTML.includes('Worst')) return false;
      if (statsContent.innerHTML.includes('rounded-full bg-indigo-500')) return false;
      if (window.document.getElementById('btn-grade-dist-full')?.textContent.trim() !== 'All') return false;
      if (!distCont || distCont.children.length === 0) return false;
      if (!statsSummary || !statsSummary.innerHTML.includes('Average') || !statsSummary.innerHTML.includes('Median') || !statsSummary.innerHTML.includes('Range')) return false;
      // Verify compact summary KPIs appear below the grade distribution curve
      if (!(distCont.compareDocumentPosition(statsSummary) & window.Node.DOCUMENT_POSITION_FOLLOWING)) return false;

      // Verify Class Performance widget title
      const perfTitle = window.document.querySelector('#gradebook-widget-stats .widget-title');
      if (!perfTitle || !perfTitle.textContent.includes('Class Performance')) return false;

      // Verify toolbar communication dropdown
      const commsBtn = window.document.getElementById('gradebook-comms-btn');
      const commsMenu = window.document.getElementById('gradebook-comms-menu');
      if (!commsBtn || !commsMenu) return false;
      if (!commsBtn.textContent.includes('Email / Copy')) return false;

      // Verify removed widgets are cleanly absent from DOM
      if (window.document.getElementById('roster-widget-enrollment')) return false;
      if (window.document.getElementById('gradebook-widget-errors')) return false;
      if (window.document.getElementById('gradebook-widget-atrisk')) return false;
      if (window.document.getElementById('roster-widget-communications')) return false;
      if (window.document.getElementById('roster-widget-health')) return false;

      // Verify timetable weekday pills auto-width grid distribution
      window.updateTimetableSidebar();
      const dayPills = window.document.getElementById('timetable-agenda-day-pills');
      if (!dayPills || dayPills.children.length !== 7) return false;
      if (!dayPills.classList.contains('grid-cols-7')) return false;
      const firstPill = dayPills.firstElementChild;
      if (!firstPill || !firstPill.classList.contains('w-full')) return false;

      // Verify Lost Teaching Days cards have no yellow/amber styling
      window.updateCalendarSidebar();
      const lostDays = window.document.getElementById('calendar-lost-days-list');
      if (lostDays && lostDays.children.length > 0) {
        if (lostDays.innerHTML.includes('bg-amber-50') || lostDays.innerHTML.includes('border-amber-200') || lostDays.innerHTML.includes('text-amber-900')) {
          return false;
        }
      }
      return true;
    }],
    ['gradebook manual status override works reliably with uniform dropdown width and compact header', () => {
      window.renderGradebook();
      const firstSelect = window.document.querySelector('.grade-status-select');
      if (!firstSelect) return false;

      // Verify all required status options are present
      const optionValues = Array.from(firstSelect.options).map(o => o.value);
      if (!optionValues.includes('') || !optionValues.includes('Passed') || !optionValues.includes('Failed') || !optionValues.includes('INC') || !optionValues.includes('WDRW') || !optionValues.includes('DRP')) {
        return false;
      }

      // Verify uniform width class is applied to all status dropdowns
      const allSelects = window.document.querySelectorAll('.grade-status-select');
      for (const sel of allSelects) {
        if (!sel.classList.contains('w-[114px]')) return false;
      }

      // Verify minimized header height & compact classes
      const headTh = window.document.querySelector('#gradebook-table-head tr:first-child th');
      if (!headTh || !headTh.classList.contains('py-1')) return false;

      // Test manually setting status override
      const testStudent = window.__probe('studentRoster')[0];
      if (!testStudent) return false;
      const prevOverride = testStudent.statusOverride || '';

      // Test override to DRP
      window.updateGradeStatusOverride(testStudent.id, 'DRP', testStudent.section);
      if (testStudent.statusOverride !== 'DRP') return false;

      // Test override to Passed
      window.updateGradeStatusOverride(testStudent.id, 'Passed', testStudent.section);
      if (testStudent.statusOverride !== 'Passed') return false;

      // Test override to Failed
      window.updateGradeStatusOverride(testStudent.id, 'Failed', testStudent.section);
      if (testStudent.statusOverride !== 'Failed') return false;

      // Test whitespace/numeric ID tolerance
      window.updateGradeStatusOverride(' ' + testStudent.id + ' ', 'INC', testStudent.section);
      if (testStudent.statusOverride !== 'INC') return false;

      // Restore original state
      window.updateGradeStatusOverride(testStudent.id, prevOverride, testStudent.section);
      return true;
    }],
    ['lesson planner modal action buttons have consistent sizing, corner radius, and iconography', () => {
      if (typeof window.openLessonModal !== 'function') {
        window.openLessonModal = window.__probe('openLessonModal');
        window.closeLessonModal = window.__probe('closeLessonModal');
      }
      const wt = window.__probe('weeklyTimetable') || [];
      const slot = wt[0] || { course: 'CVE111', section: 'B15.1' };
      window.openLessonModal('2026-08-24', slot.course, slot.section, false);

      const modal = window.document.getElementById('lesson-modal');
      if (!modal || modal.classList.contains('hidden')) return false;

      const markBtn = window.document.getElementById('btn-mark-noclass-shift');
      const prevBtn = window.document.getElementById('btn-pullback-schedule');
      const nextBtn = window.document.getElementById('btn-movelast-schedule');
      const clearBtn = modal.querySelector('[data-action="clearLessonModalData"]');
      const cancelBtn = Array.from(modal.querySelectorAll('[data-action="closeLessonModal"]')).find(b => b.textContent.includes('Cancel'));
      const saveBtn = modal.querySelector('[data-action="saveLessonModalData"]');

      if (!markBtn || !prevBtn || !nextBtn || !clearBtn || !cancelBtn || !saveBtn) return false;

      // Verify all buttons have uniform h-9, rounded-xl, and font-bold text-xs
      const btns = [markBtn, prevBtn, nextBtn, clearBtn, cancelBtn, saveBtn];
      for (const btn of btns) {
        if (!btn.classList.contains('h-9')) return false;
        if (!btn.classList.contains('rounded-xl')) return false;
        if (!btn.classList.contains('font-bold') || !btn.classList.contains('text-xs')) return false;
      }

      // Verify destructive buttons share matching rose palette
      if (!markBtn.classList.contains('bg-rose-50') || !clearBtn.classList.contains('bg-rose-50')) return false;
      if (!markBtn.classList.contains('text-rose-700') || !clearBtn.classList.contains('text-rose-700')) return false;

      // Verify secondary buttons share matching slate palette
      if (!prevBtn.classList.contains('bg-slate-100') || !nextBtn.classList.contains('bg-slate-100') || !cancelBtn.classList.contains('bg-slate-100')) return false;

      // Verify SVG icons
      if (!markBtn.querySelector('svg') || !prevBtn.querySelector('svg') || !nextBtn.querySelector('svg') || !clearBtn.querySelector('svg') || !saveBtn.querySelector('svg')) {
        return false;
      }

      window.closeLessonModal();
      return true;
    }],
    ['tab header buttons hover fill color matches the header card in both light and dark mode', () => {
      const css = fs.readFileSync(path.join(ROOT, 'css/10-components.css'), 'utf8');

      // Verify light mode hover fill color matches header card (#ffffff)
      const lightTabBtnOk = css.includes('.tab-header-btn:hover:not(:disabled)') &&
        css.includes('background-color: var(--white, #ffffff) !important;');
      if (!lightTabBtnOk) return false;

      // Verify dark mode hover fill color matches dark header card (#0f172a)
      const darkTabBtnOk = css.includes('html.theme-dark .tab-header-btn:hover:not(:disabled)') &&
        css.includes('background-color: #0f172a !important;');
      if (!darkTabBtnOk) return false;

      // Verify planner action button hover fill matches header card
      const plannerBtnOk = css.includes('.planner-action-btn:hover:not(:disabled)') &&
        css.includes('html.theme-dark .planner-action-btn:hover:not(:disabled)');
      if (!plannerBtnOk) return false;

      // Verify no remaining color-mix on tab header button hover rules
      if (css.match(/\.tab-header-btn:hover:not\(:disabled\)[^}]*color-mix/)) return false;
      if (css.match(/html\.theme-dark \.tab-header-btn:hover:not\(:disabled\)[^}]*rgba\(218,\s*165,\s*32/)) return false;

      return true;
    }],
    ['copy and paste matrix activity inherits target section start time, end time, and room', () => {
      return window.__probe(`(() => {
        const testDate = '2026-08-18';
        const srcCourse = 'CVE111';
        const srcSection = 'B15.1';
        const dstCourse = 'CVE112';
        const dstSection = 'E15.1';

        // Prepare destination slot with a distinct schedule
        let dstSlot = weeklyTimetable.find(t => t.course === dstCourse && t.section === dstSection);
        if (!dstSlot) {
          dstSlot = { course: dstCourse, section: dstSection, day: 'Tuesday', startTime: '14:00', endTime: '15:30', room: 'Lab 404' };
          weeklyTimetable.push(dstSlot);
        } else {
          dstSlot.startTime = '14:00';
          dstSlot.endTime = '15:30';
          dstSlot.room = 'Lab 404';
        }

        const srcKey = testDate + '__' + srcCourse + '__' + srcSection;
        const dstKey = testDate + '__' + dstCourse + '__' + dstSection;

        plannerEntries[srcKey] = {
          topic: 'Structural Mechanics',
          activity: 'Slide Deck & Computation',
          type: 'Lecture',
          status: 'Planned',
          notes: 'Bring engineering paper',
          startTime: '07:30',
          endTime: '09:00',
          room: 'Eng 101'
        };

        // Copy source activity
        copyMatrixActivity(testDate, srcCourse, srcSection);

        // Verify clipboard stripped original time and room
        if (activityClipboard.startTime || activityClipboard.endTime || activityClipboard.room) {
          return false;
        }
        if (activityClipboard.topic !== 'Structural Mechanics') {
          return false;
        }

        // Paste into destination section
        pasteMatrixActivity(testDate, dstCourse, dstSection);

        const pasted = plannerEntries[dstKey];
        if (!pasted) return false;

        // Verify activity details preserved
        if (pasted.topic !== 'Structural Mechanics') return false;
        if (pasted.activity !== 'Slide Deck & Computation') return false;
        if (pasted.notes !== 'Bring engineering paper') return false;

        // Verify original time and room were NOT copied
        if (pasted.startTime === '07:30' || pasted.endTime === '09:00' || pasted.room === 'Eng 101') {
          return false;
        }

        // Verify destination section's time and room were inherited
        if (pasted.startTime !== '14:00' || pasted.endTime !== '15:30' || pasted.room !== 'Lab 404') {
          return false;
        }

        // Clean up
        delete plannerEntries[srcKey];
        delete plannerEntries[dstKey];
        activityClipboard = null;
        return true;
      })()`);
    }],
    ['gradebook default sort is student name A-Z and automatically updates when new students are enrolled', () => {
      return window.__probe(`(() => {
        // 1. Initial default state
        if (gradebookSortState.col !== 'name' || gradebookSortState.direction !== 'asc') return false;

        // 2. Render gradebook for active section
        const secSelect = document.getElementById('gradebook-section-select');
        const targetSec = secSelect ? secSelect.value : (courseData.subjects[0]?.code + ' - ' + courseData.subjects[0]?.sections[0]);
        renderGradebook();

        // Check header indicator for Student Name
        const nameHead = document.querySelector('th[data-sort="name"]');
        if (!nameHead || !nameHead.textContent.includes('▲')) return false;

        // Check rendered order of student rows
        const getRowNames = () => Array.from(document.querySelectorAll('#gradebook-table-body tr')).map(tr => {
          const nameCell = tr.querySelector('.sticky-grade-col-2');
          return nameCell ? nameCell.textContent.trim().toLowerCase() : '';
        }).filter(Boolean);

        let names = getRowNames();
        if (names.length < 2) return false;
        for (let i = 0; i < names.length - 1; i++) {
          if (names[i].localeCompare(names[i + 1]) > 0) return false;
        }

        // 3. Add a student late with an alphabetically early name (e.g. "Abad, Alan")
        const testStudentId = '2020-0001';
        studentRoster.push({
          id: testStudentId,
          last: 'Abad',
          first: 'Alan',
          email: 'alan.abad@university.edu',
          section: targetSec,
          dateAdded: '2026-09-25',
          qz: 85, lab: 85, p1: 85, p2: 85, fin: 85
        });

        // Re-render gradebook (simulating Render.views('enrollment'))
        renderGradebook();

        // Verify "Abad, Alan" is at the very TOP of the table, not at the bottom
        names = getRowNames();
        if (!names[0].includes('abad')) return false;

        // Check full alphabetical order
        for (let i = 0; i < names.length - 1; i++) {
          if (names[i].localeCompare(names[i + 1]) > 0) return false;
        }

        // Clean up test student
        studentRoster = studentRoster.filter(s => s.id !== testStudentId);
        renderGradebook();
        return true;
      })()`);
    }],
    ['unified gradebook sort cycles 3-state and updates automatically on student enrollment', () => {
      return window.__probe(`(() => {
        // 1. Initial default state
        if (gradebookSortState.col !== 'name' || gradebookSortState.direction !== 'asc') return false;

        // 2. Render gradebook
        renderGradebook();

        const nameHead = document.querySelector('th[data-sort="name"]');
        if (!nameHead || !nameHead.textContent.includes('▲')) return false;

        const idHead = document.querySelector('th[data-sort="id"]');
        if (!idHead || !idHead.textContent.includes('⇅')) return false;

        // Check 3-state cycling for Student Name
        toggleGradebookSort('name'); // should become desc (Z-A)
        if (gradebookSortState.col !== 'name' || gradebookSortState.direction !== 'desc') return false;
        const nameHeadDesc = document.querySelector('th[data-sort="name"]');
        if (!nameHeadDesc || !nameHeadDesc.textContent.includes('▼')) return false;

        toggleGradebookSort('name'); // 2nd click resets to default A-Z
        if (gradebookSortState.col !== 'name' || gradebookSortState.direction !== 'asc') return false;
        const nameHeadAsc = document.querySelector('th[data-sort="name"]');
        if (!nameHeadAsc || !nameHeadAsc.textContent.includes('▲')) return false;

        return true;
      })()`);
    }],
    ['planner calendar monthly view renders 7-day columns and 1-month grid', () => {
      return window.__probe(`(() => {
        // Ensure monthly view is rendered
        setPlannerViewMode('month');
        renderPlannerMonthCalendar();

        const calContainer = document.getElementById('planner-calendar-view-container');
        if (!calContainer) return false;

        // Verify 7-day column headers
        const headerDays = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
        for (const h of headerDays) {
          if (!calContainer.textContent.includes(h)) return false;
        }

        // Verify day cells rendered (at least 28 cells)
        const cells = calContainer.querySelectorAll('.planner-calendar-cell');
        if (cells.length < 28) return false;

        // Verify day cells contain date keys
        const firstCell = cells[0];
        if (!firstCell.getAttribute('data-date')) return false;

        // Verify scroll wrapper, height adjuster resizer, and sticky header
        const scrollWrapper = document.getElementById('calendar-view-scroll-wrapper');
        if (!scrollWrapper) return false;
        const resizer = calContainer.querySelector('.main-table-bottom-resizer[data-target="calendar-view-scroll-wrapper"]');
        if (!resizer) return false;
        const stickyHeader = calContainer.querySelector('.planner-calendar-header-row');
        if (!stickyHeader) return false;
        if (!stickyHeader.classList.contains('sticky') || !stickyHeader.classList.contains('top-0') || !stickyHeader.classList.contains('z-30') || !stickyHeader.classList.contains('shadow-xs')) return false;

        // Verify resizer manual adjustment and dblclick reset
        scrollWrapper.style.setProperty('height', '520px', 'important');
        if (scrollWrapper.style.height !== '520px') return false;
        resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

        return true;
      })()`);
    }],
    ['view switcher toggles seamlessly between Monthly View and Weekly View', () => {
      return window.__probe(`(() => {
        const calContainer = document.getElementById('planner-calendar-view-container');
        const matrixContainer = document.getElementById('planner-matrix-view-container');
        const monthNav = document.getElementById('planner-month-nav-container');
        const weekNav = document.getElementById('planner-week-nav-container');
        const btnMonth = document.getElementById('btn-planner-view-month');
        const btnWeek = document.getElementById('btn-planner-view-week');

        // Verify section filter is completely absent
        if (document.getElementById('planner-section-filter') !== null) return false;
        if (document.getElementById('planner-section-filter-container') !== null) return false;

        // 1. Switch to Weekly View
        setPlannerViewMode('week');
        if (plannerViewMode !== 'week') return false;
        if (!calContainer.classList.contains('hidden')) return false;
        if (matrixContainer.classList.contains('hidden')) return false;
        if (!monthNav.classList.contains('hidden')) return false;
        if (weekNav.classList.contains('hidden')) return false;
        if (!btnWeek.classList.contains('font-bold')) return false;
        if (!btnWeek.classList.contains('app-themed-text')) return false;
        if (btnMonth.classList.contains('app-themed-text')) return false;

        // Verify matrix day & date badges have app-themed-text
        const matrixDays = document.querySelectorAll('#matrix-body .sticky-col-day span.app-themed-text');
        const matrixDates = document.querySelectorAll('#matrix-body .sticky-col-date.app-themed-text');
        if (matrixDays.length === 0 || matrixDates.length === 0) return false;

        // 2. Switch back to Monthly View
        setPlannerViewMode('month');
        if (plannerViewMode !== 'month') return false;
        if (calContainer.classList.contains('hidden')) return false;
        if (!matrixContainer.classList.contains('hidden')) return false;
        if (monthNav.classList.contains('hidden')) return false;
        if (!weekNav.classList.contains('hidden')) return false;
        if (!btnMonth.classList.contains('font-bold')) return false;
        if (!btnMonth.classList.contains('app-themed-text')) return false;
        if (btnWeek.classList.contains('app-themed-text')) return false;

        // Verify calendar weekday headers and day numbers have app-themed-text
        const calHeaders = document.querySelectorAll('.planner-calendar-header-day.app-themed-text');
        const calDayNums = document.querySelectorAll('.planner-day-header .app-themed-text');
        if (calHeaders.length === 0 || calDayNums.length === 0) return false;

        return true;
      })()`);
    }],
    ['planner month navigator advances and rewinds active month', () => {
      return window.__probe(`(() => {
        initPlannerMonthControls();
        const select = document.getElementById('planner-month-select');
        if (!select || select.options.length < 2) return false;
        const initialMonth = select.options[0].value;
        currentPlannerMonth = initialMonth;
        select.value = initialMonth;

        // Advance 1 month
        navigatePlannerMonth(1);
        if (currentPlannerMonth === initialMonth) return false;
        if (select.value !== currentPlannerMonth) return false;

        // Rewind back
        navigatePlannerMonth(-1);
        if (currentPlannerMonth !== initialMonth) return false;
        if (select.value !== initialMonth) return false;

        return true;
      })()`);
    }],
    ['google classroom single assignment csv parsing and student score import', () => {
      return window.__probe(`(() => {
        const testCSV = "Last Name,First Name,Email Address,Submission Status,Grade,Max Points\\n" +
          "Alvarez,Marco,marco.alvarez@university.edu,Turned in,49,50\\n" +
          "Bernardo,Camille,camille.bernardo@university.edu,Turned in,46,50";

        const parsed = parseGoogleClassroomCSVContent(testCSV, "Quiz 1 (Grades).csv");
        if (parsed.format !== 'google-classroom-single') return false;
        if (parsed.scoreColumns.length !== 1) return false;
        if (parsed.scoreColumns[0].maxPoints !== 50) return false;

        const secKey = 'CVE111 - E15';
        const matched = matchStudentsWithRoster(parsed.parsedRows, secKey);
        if (matched.matched.length < 2) return false;

        const subActivities = autoMatchSubActivities(parsed.scoreColumns, secKey, "Quiz 1 (Grades).csv");
        if (parsed.scoreColumns[0].matchedSubId !== 'sub_quiz_1') return false;

        // Verify score application
        const student = matched.matched[0].student;
        student.scores = student.scores || {};
        student.scores['sub_quiz_1'] = matched.matched[0].scores[parsed.scoreColumns[0].colIdx];
        if (student.scores['sub_quiz_1'] !== 49) return false;

        return true;
      })()`);
    }],
    ['google classroom all grades csv parsing with metadata and multiple activities', () => {
      return window.__probe(`(() => {
        const testAllCSV = "Last Name,First Name,Email Address,Quiz 1,Quiz 2,Act 1\\n" +
          "Points Possible,,,50,50,100\\n" +
          "Average,,,45.0,42.0,85.0\\n" +
          "Alvarez,Marco,marco.alvarez@university.edu,48,47,95\\n" +
          "Bernardo,Camille,camille.bernardo@university.edu,43,44,88";

        const parsed = parseGoogleClassroomCSVContent(testAllCSV, "Grades.csv");
        if (parsed.format !== 'google-classroom-all') return false;
        if (parsed.scoreColumns.length !== 3) return false;
        if (parsed.scoreColumns[0].maxPoints !== 50) return false;
        if (parsed.scoreColumns[2].maxPoints !== 100) return false;

        const secKey = 'CVE111 - E15';
        const matched = matchStudentsWithRoster(parsed.parsedRows, secKey);
        if (matched.matched.length !== 2) return false;

        autoMatchSubActivities(parsed.scoreColumns, secKey, "Grades.csv");
        if (parsed.scoreColumns[0].matchedSubId !== 'sub_quiz_1') return false;
        if (parsed.scoreColumns[1].matchedSubId !== 'sub_quiz_2') return false;
        if (parsed.scoreColumns[2].matchedSubId !== 'sub_lab_1') return false;

        return true;
      })()`);
    }],
    ['google classroom filters Assignment State and auto-suggests creating Quiz #3 from filename', () => {
      return window.__probe(`(() => {
        const testCSV = "Last Name,First Name,Email Address,Assignment State,Grade\\n" +
          "Alvarez,Marco,marco.alvarez@university.edu,Turned in,9\\n" +
          "Bernardo,Camille,camille.bernardo@university.edu,Turned in,8";

        const parsed = parseGoogleClassroomCSVContent(testCSV, "Quiz_3_Geotechnical_Engineering.csv");
        // Verify Assignment State column is properly ignored
        if (parsed.scoreColumns.length !== 1) return false;
        if (parsed.scoreColumns[0].cleanName.toLowerCase() !== 'grade') return false;

        const secKey = 'CVE111 - E15';
        autoMatchSubActivities(parsed.scoreColumns, secKey, "Quiz_3_Geotechnical_Engineering.csv");

        // Verify that it proposed creating Quiz #3 under Quizzes
        if (!parsed.scoreColumns[0].newSubActivity) return false;
        if (parsed.scoreColumns[0].newSubActivity.name !== 'Quiz #3') return false;
        if (parsed.scoreColumns[0].matchedSubId !== '__NEW__cat_quiz__Quiz #3') return false;

        return true;
      })()`);
    }],
    ['zipgrade scantron csv parsing and smart student id matching with omitted leading zeros', () => {
      return window.__probe(`(() => {
        // 1. Verify matchZipGradeId unit logic
        if (!matchZipGradeId('2021-0257', '257')) return false; // 0257 -> 257
        if (!matchZipGradeId('2023-0101', '101')) return false; // 0101 -> 101
        if (!matchZipGradeId('2022-1877', '1877')) return false;
        if (matchZipGradeId('2023-0101', '102')) return false;

        // 2. Parse sample ZipGrade exam export
        const zipCSV = 'QuizName,QuizClass,FirstName,LastName,ZipGradeID,ExternalID,EarnedPts,PossiblePts,PercentCorrect,Stu1,Key1,EarnedPt1,PossPt1\\n' +
          '"Exam 1 - PSAD",,,,101,,28.0,30.0,93.3,"D","D",1.0,1.0\\n' +
          '"Exam 1 - PSAD",,,,102,,25.0,30.0,83.3,"C","D",0.0,1.0';

        const parsed = parseGoogleClassroomCSVContent(zipCSV, 'Exam1PSADExport.csv');
        if (parsed.format !== 'zipgrade') return false;
        if (parsed.formatLabel !== 'ZipGrade Exam Export') return false;
        // Verify only 1 score column (EarnedPts) is extracted, discarding question breakdown
        if (parsed.scoreColumns.length !== 1) return false;
        if (parsed.scoreColumns[0].maxPoints !== 30) return false;
        if (parsed.scoreColumns[0].cleanName !== 'Exam 1 - PSAD') return false;

        // 3. Match with roster
        const matchResult = matchStudentsWithRoster(parsed.parsedRows, 'CVE111 - E15');
        // Student Marco Alvarez (2023-0101) matched to ZipGrade ID 101
        const alvarez = matchResult.matched.find(m => m.student.last === 'Alvarez');
        if (!alvarez) return false;
        if (alvarez.scores[parsed.scoreColumns[0].colIdx] !== 28) return false;

        return true;
      })()`);
    }],
    ['planner section filter is completely removed from toolbar and DOM', () => {
      return window.__probe(`(() => {
        initPlannerMonthControls();
        renderPlannerMonthCalendar();

        const filterSelect = document.getElementById('planner-section-filter');
        const filterContainer = document.getElementById('planner-section-filter-container');
        if (filterSelect !== null || filterContainer !== null) return false;

        // Verify monthly calendar renders scheduled class pills without filter restrictions
        const pills = document.querySelectorAll('#planner-calendar-view-container .planner-class-pill');
        if (pills.length === 0) return false;

        return true;
      })()`);
    }],
    ['planner day inspector modal opens with full class schedule and action buttons', () => {
      return window.__probe(`(() => {
        const modal = document.getElementById('planner-day-inspector-modal');
        if (!modal) return false;

        // Open inspector for a known class date
        const testDate = '2026-08-18';
        openPlannerDayInspector(testDate);
        if (modal.classList.contains('hidden')) return false;
        if (activeDayInspectorDate !== testDate) return false;

        // Check header title
        const titleEl = document.getElementById('day-inspector-title');
        if (!titleEl || !titleEl.textContent.includes('2026')) return false;

        // Check class cards and action buttons
        const listEl = document.getElementById('day-inspector-classes-list');
        if (!listEl) return false;
        const copyBtns = listEl.querySelectorAll('[data-action="copyMatrixActivity"]');
        const pasteBtns = listEl.querySelectorAll('[data-action="pasteMatrixActivity"]');
        const editBtns = listEl.querySelectorAll('[data-action="openLessonModal"]');

        if (copyBtns.length === 0 || pasteBtns.length === 0 || editBtns.length === 0) return false;

        // Close inspector
        closePlannerDayInspector();
        if (!modal.classList.contains('hidden')) return false;
        if (activeDayInspectorDate !== null) return false;

        return true;
      })()`);
    }],
    ['planner calendar day cells render 2-column vertical subgrids for AM and PM with dynamic row spanning and no time labels', () => {
      return window.__probe(`(() => {
        setPlannerViewMode('month');
        renderPlannerMonthCalendar();

        // 1. Check mapping math for vertical rows (Row 1–9)
        const m1 = mapTimeToGridRow(450, 540, 'AM'); // 7:30–9:00 -> row 1, span 3
        const m2 = mapTimeToGridRow(480, 540, 'AM'); // 8:00–9:00 -> row 2, span 2
        const m3 = mapTimeToGridRow(780, 870, 'PM'); // 1:00–2:30 -> row 1, span 3
        const m4 = mapTimeToGridRow(960, 1020, 'PM'); // 4:00–5:00 -> row 7, span 2

        if (m1.startRow !== 1 || m1.span !== 3) return false;
        if (m2.startRow !== 2 || m2.span !== 2) return false;
        if (m3.startRow !== 1 || m3.span !== 3) return false;
        if (m4.startRow !== 7 || m4.span !== 2) return false;

        // 2. Check 2-column containers exist in rendered cells
        const twoColContainers = Array.from(document.querySelectorAll('#planner-calendar-view-container .calendar-2col-container'));
        if (twoColContainers.length === 0) return false;

        // 3. Verify absence of time labels (no "AM (" or "PM (" displayed in cells)
        const firstCell = document.querySelector('#planner-calendar-view-container .planner-calendar-cell');
        if (!firstCell) return false;
        if (firstCell.textContent.includes('AM (') || firstCell.textContent.includes('PM (')) return false;

        // 4. Check 9 vertical empty slot rows exist in an active month day column
        const subgridCols = Array.from(document.querySelectorAll('#planner-calendar-view-container .calendar-subgrid-col'));
        if (subgridCols.length === 0) return false;
        const activeCol = subgridCols.find(col => col.querySelectorAll('.planner-empty-slot').length > 0);
        if (!activeCol) return false;
        const slots = activeCol.querySelectorAll('.planner-empty-slot');
        if (slots.length !== 9) return false;

        // Verify slot attributes and time label
        const slot1 = slots[0];
        if (!slot1.getAttribute('data-action') || slot1.getAttribute('data-action') !== 'openAddActivityModal') return false;
        if (!slot1.getAttribute('data-start-time')) return false;
        const timeLabel = slot1.querySelector('.planner-slot-time-label');
        if (!timeLabel || !timeLabel.textContent.trim()) return false;

        // 5. Verify weekend cells (Sunday/Saturday) render the 2-column subgrid and retain #f8fafc styling
        const allCells = Array.from(document.querySelectorAll('#planner-calendar-view-container .planner-calendar-cell'));
        const weekendCells = allCells.filter((_, idx) => (idx % 7 === 0 || idx % 7 === 6));
        if (weekendCells.length === 0) return false;
        const allWeekendHaveSubgrid = weekendCells.every(c => c.querySelector('.calendar-2col-container'));
        if (!allWeekendHaveSubgrid) return false;
        const hasWeekendMutedBg = weekendCells.some(c => c.classList.contains('bg-[#f8fafc]'));
        if (!hasWeekendMutedBg) return false;

        return true;
      })()`);
    }],
    ['planner calendar pills strictly display Subject Code and Section with state-based styling and popover', () => {
      return window.__probe(`(() => {
        setPlannerViewMode('month');
        renderPlannerMonthCalendar();

        const pills = document.querySelectorAll('#planner-calendar-view-container .planner-calendar-pill');
        if (pills.length === 0) return false;

        const firstPill = pills[0];
        const spans = firstPill.querySelectorAll('span');
        if (spans.length !== 2) return false;

        // Line 1: Subject Code, Line 2: Section
        const code = firstPill.getAttribute('data-course');
        const sec = firstPill.getAttribute('data-section');
        if (spans[0].textContent.trim() !== code || spans[1].textContent.trim() !== sec) return false;
        if (!firstPill.querySelector('.planner-pill-code') || !firstPill.querySelector('.planner-pill-section')) return false;

        // Check 3-state styling
        const solidStyle = getSubjectPillStyles('CVE111', true, false);
        const unplannedStyle = getSubjectPillStyles('CVE111', false, false);
        const noclassStyle = getSubjectPillStyles('CVE111', false, true);
        if (!solidStyle.includes('text-white') || !solidStyle.includes('shadow-2xs')) return false;
        if (!unplannedStyle.includes('border-[1.5px]') && !unplannedStyle.includes('border-solid')) return false;
        if (unplannedStyle.includes('line-through')) return false;
        if (!noclassStyle.includes('line-through') || !noclassStyle.includes('#f1f5f9')) return false;

        // Popover functions
        showPlannerPillPopover(firstPill);
        const popover = document.getElementById('planner-calendar-popover');
        if (!popover) return false;
        hidePlannerPillPopover();

        // Expanding Card verification (Weekly View behavior on hover)
        const expandedCards = document.querySelectorAll('#planner-calendar-view-container .planner-calendar-expanded-card');
        if (expandedCards.length === 0) return false;
        const firstExpandedCard = expandedCards[0];
        const copyBtn = firstExpandedCard.querySelector('[data-action="copyMatrixActivity"]');
        const pasteBtn = firstExpandedCard.querySelector('[data-action="pasteMatrixActivity"]');
        const editBtn = firstExpandedCard.querySelector('[data-action="openLessonModal"]');
        if (!copyBtn || !pasteBtn || !editBtn) return false;

        return true;
      })()`);
    }],
    ['add activity modal opens on empty slot click with scope options, auto-fill, and overlap validation', () => {
      return window.__probe(`(() => {
        const modal = document.getElementById('add-activity-modal');
        if (!modal) return false;

        const testDate = '2026-08-17'; // Monday
        // 1. Open modal for 7:30 slot
        openAddActivityModal({
          dateKey: testDate,
          startTime: '07:30',
          endTime: '08:30',
          period: 'AM',
          unit: 1
        });

        if (modal.classList.contains('hidden')) { console.log('DEBUG: add modal is hidden'); return false; }

        // Check prefilled inputs
        const startTimeEl = document.getElementById('add-modal-start-time');
        const endTimeEl = document.getElementById('add-modal-end-time');
        if (!startTimeEl || startTimeEl.value !== '07:30') return false;

        // Check scope radios
        const radioRegular = document.getElementById('scope-regular');
        const radioOther = document.getElementById('scope-other');
        if (!radioRegular || !radioOther) return false;

        // Toggle to Other Subject / Makeup
        radioOther.checked = true;
        onSubjectScopeRadioChange(null, radioOther);
        const typeEl = document.getElementById('add-modal-type');
        if (!typeEl || typeEl.value !== 'Makeup Class') return false;

        // Check subject select has all active subjects
        const select = document.getElementById('add-activity-subject-select');
        if (!select || select.options.length === 0) return false;

        // Set target subject to CVE155__I15 to test overlap validation against Monday 09:00 CVE111 B15.1 (09:00-11:30)
        select.value = 'CVE155__I15';
        startTimeEl.value = '09:30';
        endTimeEl.value = '11:00';
        const hasNoConflict = validateAddActivityTimeLive();
        const errorBanner = document.getElementById('add-activity-error-banner');
        if (hasNoConflict === true || errorBanner.classList.contains('hidden')) return false;

        // Test non-overlapping time
        startTimeEl.value = '07:30';
        endTimeEl.value = '08:30';
        const validResult = validateAddActivityTimeLive();
        if (validResult !== true || !errorBanner.classList.contains('hidden')) return false;

        // Test Save
        const testTopic = 'SMOKE TEST ADD ACTIVITY';
        document.getElementById('add-modal-topic').value = testTopic;
        saveAddActivityModal();

        // Verify entry saved in plannerEntries
        const savedKey = testDate + '__CVE155__I15';
        const savedEntry = plannerEntries[savedKey];
        if (!savedEntry || savedEntry.topic !== testTopic) return false;

        // Clean up
        delete plannerEntries[savedKey];
        saveAppState();

        closeAddActivityModal();
        if (!modal.classList.contains('hidden')) return false;

        return true;
      })()`);
    }],
    ['export/import center modal reflects unified class record & roster tab and controls', () => {
      try {
        return window.__probe(`(() => {
          // 1. Verify modal sub-tabs structure
          const tabPlanner = document.getElementById('ei-tab-planner');
          const tabCourses = document.getElementById('ei-tab-courses');
          const tabGrades = document.getElementById('ei-tab-grades');
          const tabBackup = document.getElementById('ei-tab-backup');
          const tabRoster = document.getElementById('ei-tab-roster');
          const panelRoster = document.getElementById('ei-panel-roster');

          if (!tabPlanner || !tabCourses || !tabGrades || !tabBackup) throw new Error('tabs missing');
          if (tabRoster || panelRoster) throw new Error('roster tab or panel still present');
          if (!tabGrades.textContent.includes('Class Record & Roster')) throw new Error('tabGrades text mismatch: ' + tabGrades.textContent);

          // 2. Verify unified panel contains both roster and gradebook controls
          const panelGrades = document.getElementById('ei-panel-grades');
          if (!panelGrades) throw new Error('panelGrades missing');
          const rosterSecSelect = panelGrades.querySelector('#ei-roster-export-section');
          const exportRosterBtn = panelGrades.querySelector('[data-action="exportRosterCSV"]');
          const importRosterFile = panelGrades.querySelector('#ei-roster-file');
          const exportGradesBtn = panelGrades.querySelector('[data-action="exportGradebookCSV"]');
          const importGradesFile = panelGrades.querySelector('#ei-grades-file');

          if (!rosterSecSelect || !exportRosterBtn || !importRosterFile || !exportGradesBtn || !importGradesFile) {
            throw new Error('control missing: ' + JSON.stringify({ rosterSecSelect: !!rosterSecSelect, exportRosterBtn: !!exportRosterBtn, importRosterFile: !!importRosterFile, exportGradesBtn: !!exportGradesBtn, importGradesFile: !!importGradesFile }));
          }

          // 3. Verify modal opens with gradebook/roster auto-routing
          switchTab('gradebook');
          openExportImportModal();
          const modal = document.getElementById('export-import-modal');
          if (!modal || modal.classList.contains('hidden')) throw new Error('modal hidden or missing');
          if (panelGrades.classList.contains('hidden')) throw new Error('panelGrades hidden');
          if (!tabGrades.classList.contains('app-themed-btn-primary')) throw new Error('tabGrades class: ' + tabGrades.className);
          if (rosterSecSelect.options.length === 0) throw new Error('rosterSecSelect options 0');

          // 4. Verify tab switching and roster fallback alias
          switchExportImportTab('courses');
          const panelCourses = document.getElementById('ei-panel-courses');
          if (!panelCourses || panelCourses.classList.contains('hidden')) throw new Error('panelCourses hidden');
          if (!panelGrades.classList.contains('hidden')) throw new Error('panelGrades should be hidden');

          switchExportImportTab('roster'); // should redirect to grades
          if (panelGrades.classList.contains('hidden')) throw new Error('panelGrades hidden after roster switch');

          closeExportImportModal();
          if (!modal.classList.contains('hidden')) throw new Error('modal not closed');

          return true;
        })()`);
      } catch (err) {
        console.log('      Check export/import modal failed:', err.message);
        return false;
      }
    }],
    ['gradebook header and sidebar consolidation delivers clean layout', () => {
      try {
        return window.__probe(`(() => {
          // 1. Verify header has consolidated menus
          const headerCard = document.querySelector('#tab-content-gradebook .app-tab-header-card');
          if (!headerCard) throw new Error('headerCard missing');
          const enrollWrap = headerCard.querySelector('#gradebook-enroll-menu-wrap');
          const moreWrap = headerCard.querySelector('#gradebook-more-menu-wrap');
          if (!enrollWrap || !moreWrap) throw new Error('enrollWrap or moreWrap missing');

          // Top-level action buttons in header should be exactly 5
          const topBtns = headerCard.querySelectorAll('.flex.items-center > button.tab-header-btn, .flex.items-center > div.relative > button.tab-header-btn');
          if (topBtns.length !== 5) throw new Error('expected 5 top header buttons, got: ' + topBtns.length);

          // 2. Verify toolbar has Collapse and Communications
          const collapseBtn = document.getElementById('gradebook-collapse-toggle-btn');
          const commsWrap = document.getElementById('gradebook-comms-menu-wrap');
          if (!collapseBtn || !commsWrap) throw new Error('collapseBtn or commsWrap missing');

          // 3. Verify sidebar has Class Performance and Student Portal Access widgets
          const sidebar = document.getElementById('sidebar-gradebook');
          if (!sidebar) throw new Error('sidebar missing');
          const widgets = Array.from(sidebar.children).filter(el => el.id);
          const widgetIds = widgets.map(w => w.id);
          if (widgetIds.length !== 2 || !widgetIds.includes('gradebook-widget-stats') || !widgetIds.includes('gradebook-widget-portal-access')) {
            throw new Error('expected gradebook-widget-stats and gradebook-widget-portal-access, got: ' + widgetIds.join(', '));
          }

          // 4. Verify menu toggles
          toggleGradebookEnrollMenu();
          const enrollMenu = document.getElementById('gradebook-enroll-menu');
          if (!enrollMenu || enrollMenu.classList.contains('hidden')) throw new Error('enrollMenu not toggled open');

          toggleGradebookMoreMenu();
          const moreMenu = document.getElementById('gradebook-more-menu');
          if (!moreMenu || moreMenu.classList.contains('hidden')) throw new Error('moreMenu not toggled open');
          if (!enrollMenu.classList.contains('hidden')) throw new Error('enrollMenu should be closed when moreMenu opens');

          closeGradebookMenus();
          if (!moreMenu.classList.contains('hidden')) throw new Error('moreMenu not closed');

          return true;
        })()`);
      } catch (err) {
        console.log('      Check consolidation failed:', err.message);
        return false;
      }
    }],
    ['duplicate student enrollment alert banner and enrollment validation prevent cross-section duplicates', () => {
      try {
        return window.__probe(`(() => {
          // 1. Verify alert banner exists and is hidden when healthy
          const alertEl = document.getElementById('gradebook-duplicate-id-alert');
          const msgEl = document.getElementById('gradebook-duplicate-id-msg');
          if (!alertEl || !msgEl) throw new Error('gradebook-duplicate-id-alert or msg missing');
          if (!alertEl.classList.contains('hidden')) throw new Error('alert banner should be hidden by default');

          // 2. Test duplicate detection: add student with same ID into another section of same course code
          const origLen = studentRoster.length;
          const sample = studentRoster[0];
          if (!sample) throw new Error('studentRoster empty');
          const sampleCourse = (sample.section || '').split(' - ')[0].trim();

          // Find another section for the same course code
          const otherSecObj = courseData.subjects.find(sub => sub.code === sampleCourse);
          if (!otherSecObj || !otherSecObj.sections || otherSecObj.sections.length < 2) {
            // Course only has 1 section in sample, create a temporary second section
            if (otherSecObj) otherSecObj.sections.push('TEMP_SEC');
          }
          const conflictingSec = otherSecObj.sections.map(s => sampleCourse + ' - ' + s).find(s => s !== sample.section) || (sampleCourse + ' - TEMP_SEC');

          // Inject a duplicate student into conflictingSec
          const testDupeId = 'TEST-DUPE-999';
          studentRoster.push({
            id: testDupeId,
            last: 'TestDuplicate',
            first: 'Student',
            email: 'test.dupe@university.edu',
            section: sample.section,
            scores: {}
          });
          studentRoster.push({
            id: testDupeId,
            last: 'TestDuplicate',
            first: 'Student',
            email: 'test.dupe@university.edu',
            section: conflictingSec,
            scores: {}
          });

          // Verify checkGradebookDuplicateAlert unhides banner with duplicate info
          checkGradebookDuplicateAlert();
          if (alertEl.classList.contains('hidden')) throw new Error('alert banner should be visible when duplicates exist');
          if (!msgEl.innerHTML.includes(testDupeId)) throw new Error('alert message does not mention duplicate student ID');

          // 3. Test highlightDuplicateStudentInGradebook action
          const actionBtn = alertEl.querySelector('[data-action="highlightDuplicateStudentInGradebook"]');
          if (!actionBtn) throw new Error('no highlight duplicate action button found');
          highlightDuplicateStudentInGradebook(null, actionBtn);
          const searchInput = document.getElementById('gradebook-search');
          if (!searchInput || searchInput.value !== testDupeId) throw new Error('searchInput not populated with duplicate student ID');

          // 4. Test saveSingleStudent validation rejects duplicate in same course
          openAddSingleStudentModal();
          document.getElementById('stud-id').value = testDupeId;
          document.getElementById('stud-last').value = 'TestDuplicate';
          document.getElementById('stud-first').value = 'Student';
          document.getElementById('stud-section').value = sample.section;
          const preCount = studentRoster.length;
          saveSingleStudent();
          if (studentRoster.length !== preCount) throw new Error('saveSingleStudent should reject duplicate student ID');
          closeSingleStudentModal();

          // 5. Cleanup test students and verify banner re-hides
          studentRoster = studentRoster.filter(s => s.id !== testDupeId);
          if (otherSecObj) otherSecObj.sections = otherSecObj.sections.filter(s => s !== 'TEMP_SEC');
          if (searchInput) searchInput.value = '';
          renderGradebook();
          if (!alertEl.classList.contains('hidden')) throw new Error('alert banner should re-hide after duplicates are resolved');

          return true;
        })()`);
      } catch (err) {
        console.log('      Duplicate alert & validation check failed:', err.message);
        return false;
      }
    }],
    ['dashboard renders executive KPI metrics, flight board, sections grid, and radar actions', () => {
      try {
        return window.__probe(`(() => {
          // 1. Switch to Dashboard tab to ensure clean state
          switchTab('dashboard');
          const dashBtn = document.getElementById('tab-btn-dashboard');
          const dashContent = document.getElementById('tab-content-dashboard');
          const plannerBtn = document.getElementById('tab-btn-planner');
          const plannerContent = document.getElementById('tab-content-planner');

          if (!dashBtn || !dashContent) throw new Error('dashboard tab button or content container missing');
          if (dashBtn.getAttribute('aria-selected') !== 'true') throw new Error('tab-btn-dashboard should have aria-selected=true');
          if (!dashBtn.classList.contains('is-active-tab')) throw new Error('tab-btn-dashboard should have is-active-tab class');
          if (dashContent.classList.contains('hidden')) throw new Error('tab-content-dashboard should not be hidden when active');
          if (!plannerContent.classList.contains('hidden')) throw new Error('tab-content-planner should be hidden when dashboard is active');

          // 2. Verify calculateDashboardStats output
          if (typeof calculateDashboardStats !== 'function') throw new Error('calculateDashboardStats function missing');
          const stats = calculateDashboardStats();
          if (!stats || typeof stats !== 'object') throw new Error('calculateDashboardStats returned non-object');
          if (typeof stats.weeklyHours !== 'string') throw new Error('weeklyHours missing in stats');
          if (typeof stats.subjectCount !== 'number') throw new Error('subjectCount missing in stats');
          if (typeof stats.sectionCount !== 'number') throw new Error('sectionCount missing in stats');
          if (!Array.isArray(stats.sectionMetrics)) throw new Error('sectionMetrics is not an array');
          if (!Array.isArray(stats.actionItems)) throw new Error('actionItems is not an array');

          // 3. Verify DOM rendered elements
          const header = dashContent.querySelector('.app-tab-header-card');
          if (!header || !header.textContent.includes('Faculty Command Center')) throw new Error('Faculty Command Center header missing');

          // Verify 5 top KPI cards
          const kpis = dashContent.querySelectorAll('.grid.grid-cols-1 > div[data-action]');
          if (kpis.length < 4) throw new Error('expected at least 4 top KPI cards, found: ' + kpis.length);

          // Verify section performance cards exist
          const sectionCards = dashContent.querySelectorAll('#dashboard-sections-grid > div');
          if (stats.sectionCount > 0 && sectionCards.length === 0) throw new Error('dashboard-sections-grid has no section cards');

          return true;
        })()`);
      } catch (err) {
        console.log('      Dashboard initialization check failed:', err.message);
        return false;
      }
    }],
    ['dashboard interactive actions (switchTab, toggleMeetingCompletedFromDashboard, jumpToSectionGradebook)', () => {
      try {
        return window.__probe(`(() => {
          // 1. Test switchTab between dashboard and planner
          switchTab('planner');
          const dashContent = document.getElementById('tab-content-dashboard');
          const plannerContent = document.getElementById('tab-content-planner');
          if (!dashContent.classList.contains('hidden')) throw new Error('dashContent should be hidden after switchTab(planner)');
          if (plannerContent.classList.contains('hidden')) throw new Error('plannerContent should be visible after switchTab(planner)');

          switchTab('dashboard');
          if (dashContent.classList.contains('hidden')) throw new Error('dashContent should be visible after switchTab(dashboard)');
          if (!plannerContent.classList.contains('hidden')) throw new Error('plannerContent should be hidden after switchTab(dashboard)');

          // 2. Test toggleMeetingCompletedFromDashboard
          const sampleDate = '2026-09-01';
          const sampleCourse = 'CS101';
          const sampleSection = 'SEC-TEST';
          const cellKey = sampleDate + '__' + sampleCourse + '__' + sampleSection;
          const preStatus = plannerEntries[cellKey] ? plannerEntries[cellKey].status : undefined;

          toggleMeetingCompletedFromDashboard(null, null, {
            date: sampleDate,
            course: sampleCourse,
            section: sampleSection
          });
          if (!plannerEntries[cellKey] || plannerEntries[cellKey].status !== 'Completed') {
            throw new Error('toggleMeetingCompletedFromDashboard failed to mark slot as Completed');
          }

          // Toggle back
          toggleMeetingCompletedFromDashboard(null, null, {
            date: sampleDate,
            course: sampleCourse,
            section: sampleSection
          });
          if (!plannerEntries[cellKey] || plannerEntries[cellKey].status !== 'Planned') {
            throw new Error('toggleMeetingCompletedFromDashboard failed to toggle slot back to Planned');
          }
          if (preStatus === undefined) {
            delete plannerEntries[cellKey];
          }

          // 3. Test jumpToSectionGradebook
          jumpToSectionGradebook(null, null, { section: 'SEC1', filterAtrisk: 'false' });
          const gbContent = document.getElementById('tab-content-gradebook');
          if (gbContent.classList.contains('hidden')) throw new Error('gradebook content should be visible after jumpToSectionGradebook');

          // Return to dashboard
          switchTab('dashboard');
          if (dashContent.classList.contains('hidden')) throw new Error('dashContent should be visible after returning to dashboard');

          return true;
        })()`);
      } catch (err) {
        console.log('      Dashboard interactive actions check failed:', err.message);
        return false;
      }
    }],
    ['student 360 profile drawer opens with performance stats, what-if solver, and consultation notes', () => {
      try {
        return window.__probe(`(() => {
          if (!studentRoster || studentRoster.length === 0) throw new Error('studentRoster empty');
          const sampleStudent = studentRoster[0];

          // 1. Open Student Profile
          openStudentProfile(sampleStudent.id);
          const drawer = document.getElementById('student-profile-drawer');
          const content = document.getElementById('student-profile-drawer-content');
          if (!drawer || drawer.classList.contains('hidden')) throw new Error('drawer is hidden after openStudentProfile');
          if (!content || !content.textContent.includes(sampleStudent.last)) throw new Error('content does not include student name');

          // 2. Switch to What-If tab and test simulation
          switchStudentProfileTab('whatif');
          if (!content.textContent.includes('Simulated Term Outcome')) throw new Error('What-if panel missing');
          const firstSlider = content.querySelector('input[type="range"][data-cat-id]');
          if (!firstSlider) throw new Error('What-if slider missing');
          const catId = firstSlider.dataset.catId;
          firstSlider.value = '88';
          updateWhatIfScoreSlider(null, firstSlider, { catId });
          if (!content.textContent.includes('Target Score Advisory')) throw new Error('Target score advisory missing');
          const catInput = document.getElementById('whatif-cat-input-' + catId);
          if (!catInput || catInput.value !== '88') throw new Error('category number input not synced with slider');

          // Sub-activity granular simulation testing
          const subSlider = content.querySelector('input[type="range"][data-sub-id]');
          if (subSlider) {
            const subId = subSlider.dataset.subId;
            const subCatId = subSlider.dataset.catId;
            const maxScore = parseFloat(subSlider.dataset.maxScore) || 100;
            subSlider.value = String(Math.round(maxScore * 0.9));
            updateWhatIfSubScoreSlider(null, subSlider, { subId, catId: subCatId, maxScore });
            const subBadge = document.getElementById('whatif-sub-badge-' + subId);
            if (!subBadge || !subBadge.textContent.includes('90%')) throw new Error('sub-activity badge not updated with simulated percentage');

            // Test quick sub-activity preset
            setWhatIfSubScorePreset(null, null, { subId, catId: subCatId, maxScore, ratio: 1 });
            if (!subBadge.textContent.includes('100%')) throw new Error('sub preset 100% failed to update badge');
          }

          // Test Reset simulation
          resetWhatIfSimulation();
          const refreshedSlider = content.querySelector('input[type="range"][data-cat-id]');
          if (!refreshedSlider) throw new Error('slider missing after reset');

          // 3. Switch to Notes tab and test adding consultation note
          switchStudentProfileTab('notes');
          const noteText = document.getElementById('new-note-text');
          if (!noteText) throw new Error('new-note-text missing');
          noteText.value = 'Met with student regarding Quiz #1 consultation and make-up plan.';
          saveNewConsultationNote();
          const notesHistory = getNotesForStudent(sampleStudent.id);
          if (notesHistory.length === 0) throw new Error('note was not saved');

          // Clean up note
          deleteConsultationNote(null, null, { index: notesHistory.length - 1 });
          closeStudentProfile();
          if (!drawer.classList.contains('hidden')) throw new Error('drawer still visible after close');

          return true;
        })()`);
      } catch (err) {
        console.log('      Student 360 profile check failed:', err.message);
        return false;
      }
    }],
    ['planner and gradebook assessment linking automatically creates sub-activity in class record', () => {
      try {
        return window.__probe(`(() => {
          const sampleSubject = courseData.subjects[0].code;
          const sampleSection = courseData.subjects[0].sections[0];
          const sectionKey = sampleSubject + ' - ' + sampleSection;
          const preConfig = getGradingConfig(sectionKey);
          const quizCat = preConfig.categories.find(c => c.id === 'cat_quiz') || preConfig.categories[0];

          // Test linkAssessmentToGradebook directly
          const testSubName = 'Quiz Test Unit 4';
          const success = linkAssessmentToGradebook(sampleSubject, sampleSection, quizCat.id, testSubName, 75);
          if (!success) throw new Error('linkAssessmentToGradebook returned false');

          const updatedConfig = getGradingConfig(sectionKey);
          const updatedQuizCat = updatedConfig.categories.find(c => c.id === quizCat.id);
          const found = updatedQuizCat.subActivities.find(s => s.name === testSubName);
          if (!found || found.maxScore !== 75) throw new Error('new sub-activity not found with correct maxScore');

          // Clean up test sub-activity
          updatedQuizCat.subActivities = updatedQuizCat.subActivities.filter(s => s.name !== testSubName);
          courseData.gradingConfigs[sectionKey] = updatedConfig;
          saveAppState();

          return true;
        })()`);
      } catch (err) {
        console.log('      Assessment linking check failed:', err.message);
        return false;
      }
    }],
    ['syllabus distributor auto-distributes outline topics across scheduled meetings with undo support', () => {
      try {
        return window.__probe(`(() => {
          openSyllabusDistributorModal();
          const modal = document.getElementById('syllabus-distributor-modal');
          if (!modal || modal.classList.contains('hidden')) throw new Error('syllabus-distributor-modal not opened');

          const courseSelect = document.getElementById('syllabus-dist-course-select');
          const topicsInput = document.getElementById('syllabus-dist-topics-input');
          if (!courseSelect || !topicsInput) throw new Error('courseSelect or topicsInput missing');

          const val = courseSelect.value;
          if (!val) throw new Error('no valid course section option in distributor');
          const [subject, section] = val.split('__');
          const schedDates = getScheduledDatesForSection(subject, section);
          if (schedDates.length === 0) throw new Error('no scheduled dates for section');

          // Set test topics with overwrite mode
          const modeSelect = document.getElementById('syllabus-dist-mode');
          if (modeSelect) modeSelect.value = 'overwrite';
          topicsInput.value = 'Topic Alpha: Statics\\nTopic Beta: Friction\\nQuiz #9: Assessment';
          executeAutoDistributeSyllabus();

          const key0 = schedDates[0].dateKey + '__' + subject + '__' + section;
          if (!plannerEntries[key0] || !plannerEntries[key0].topic.includes('Topic Alpha')) {
            throw new Error('first topic not distributed to meeting 1');
          }

          // Test Ctrl+Z undo restores state
          undoPlannerAction();
          if (plannerEntries[key0] && plannerEntries[key0].topic.includes('Topic Alpha')) {
            throw new Error('undoPlannerAction did not revert auto-distributed topic');
          }

          return true;
        })()`);
      } catch (err) {
        console.log('      Syllabus distributor check failed:', err.message);
        return false;
      }
    }],
    ['global command palette opens via shortcut and searches students, sections, and actions', () => {
      try {
        return window.__probe(`(() => {
          openCommandPalette();
          const modal = document.getElementById('command-palette-modal');
          const input = document.getElementById('command-palette-input');
          const results = document.getElementById('command-palette-results');
          if (!modal || modal.classList.contains('hidden')) throw new Error('command-palette-modal is not open');

          // Search for "Planner"
          input.value = 'Planner';
          onCommandPaletteInputChange({ target: input });
          if (!results.innerHTML.includes('Lesson Planner')) throw new Error('Lesson Planner not found in search results');

          // Search for student
          const s = studentRoster[0];
          input.value = s.last;
          onCommandPaletteInputChange({ target: input });
          if (!results.innerHTML.includes(s.last)) throw new Error('student not found in command palette search results');

          closeCommandPalette();
          if (!modal.classList.contains('hidden')) throw new Error('command-palette-modal still visible after close');

          return true;
        })()`);
      } catch (err) {
        console.log('      Command palette check failed:', err.message);
        return false;
      }
    }],
    ['class record & roster supports filtering by similar subject across all its sections', () => {
      try {
        return window.__probe(`(() => {
          const secSelect = document.getElementById('gradebook-section-select');
          if (!secSelect) throw new Error('gradebook-section-select not found');
          renderGradebook();

          // Multi-section subject (CVE111) should expose subject:CVE111 inside an optgroup
          const subjectOpt = secSelect.querySelector('option[value="subject:CVE111"]');
          if (!subjectOpt) throw new Error('missing subject:CVE111 option');
          if (secSelect.querySelectorAll('optgroup').length < 1) throw new Error('expected subject optgroups');

          // Switch to combined subject scope
          const prevVal = secSelect.value;
          secSelect.value = 'subject:CVE111';
          renderGradebook();

          const expectedStudents = studentRoster.filter(s => s.section && s.section.startsWith('CVE111 - '));
          const rows = Array.from(document.querySelectorAll('#gradebook-table-body tr[data-student-id]'));
          if (rows.length !== expectedStudents.length || rows.length === 0) {
            throw new Error('expected ' + expectedStudents.length + ' rows, got ' + rows.length);
          }

          // All rows must belong to CVE111 and span multiple sections
          const renderedSections = new Set(rows.map(r => r.getAttribute('data-section')));
          if (renderedSections.size < 2) throw new Error('expected multiple sections rendered in subject scope');
          for (const sec of renderedSections) {
            if (!sec.startsWith('CVE111 - ')) throw new Error('unexpected section in CVE111 subject scope: ' + sec);
          }

          // Sortable Section column should be present in thead and tfoot
          const sectionTh = document.querySelector('#gradebook-table-head th[data-sort="section"]');
          if (!sectionTh) throw new Error('missing Section column header in subject scope');
          const countBadge = document.getElementById('gradebook-count-badge');
          if (!countBadge || !countBadge.textContent.includes('CVE111')) {
            throw new Error('unexpected count badge: ' + (countBadge && countBadge.textContent));
          }

          // Sidebar stats badge should reflect combined subject enrollment
          const statsBadge = document.getElementById('gradebook-stats-badge');
          if (!statsBadge || !statsBadge.textContent.includes(expectedStudents.length + ' Enrolled')) {
            throw new Error('sidebar stats badge mismatch: ' + (statsBadge && statsBadge.textContent));
          }

          // Grading Criteria & Grading Scale modals should pre-select subject scope
          openGradingCriteriaModal();
          const criteriaScope = document.getElementById('grading-criteria-scope');
          if (!criteriaScope || criteriaScope.value !== 'course__CVE111') {
            throw new Error('grading criteria scope not pre-selected to course__CVE111');
          }
          closeGradingCriteriaModal();

          openGradingScaleModal();
          const scaleScope = document.getElementById('grading-scale-scope-select');
          if (!scaleScope || scaleScope.value !== 'subject:CVE111') {
            throw new Error('grading scale scope not pre-selected to subject:CVE111');
          }
          closeGradingScaleModal();

          // Switch back to single section and verify Section column is removed
          secSelect.value = prevVal;
          renderGradebook();
          if (document.querySelector('#gradebook-table-head th[data-sort="section"]')) {
            throw new Error('Section column should be hidden in single-section view');
          }

          return true;
        })()`);
      } catch (err) {
        console.log('      Subject filter check failed:', err.message);
        return false;
      }
    }],
    ['quick grade single-activity dialog opens, edits scores, supports bulk fill/paste/undo, and syncs', () => {
      try {
        return window.__probe(`(() => {
          switchTab('gradebook');
          renderGradebook();

          // 1. Verify Quick Grade toolbar button & column-header trigger exist
          const toolbarBtn = document.getElementById('gradebook-quick-grade-btn');
          const headerBtn = document.querySelector('#gradebook-table-head button[data-action="openQuickGradeModal"]');
          if (!toolbarBtn || !headerBtn) throw new Error('Missing Quick Grade trigger buttons');

          const targetSubId = headerBtn.dataset.subId;
          openQuickGradeModal(targetSubId);

          const dialog = document.getElementById('quick-grade-modal');
          if (!dialog || !dialog.hasAttribute('open')) throw new Error('Quick Grade dialog did not open');

          const rows = document.querySelectorAll('#quick-grade-list-container .quick-grade-row');
          if (rows.length === 0) throw new Error('Quick Grade rendered 0 student rows');

          // 2. Edit first student's score and verify model sync
          const firstInput = document.querySelector('#quick-grade-list-container input[data-qg-index="0"]');
          const studentId = firstInput.dataset.student;
          const studentSec = firstInput.dataset.section;
          const origStudent = studentRoster.find(s => s.id === studentId && s.section === studentSec);
          const origVal = origStudent.scores[targetSubId];

          firstInput.value = '17.5';
          onQuickGradeScoreBlur(firstInput, firstInput.dataset);
          if (origStudent.scores[targetSubId] !== 17.5) throw new Error('Score did not sync to studentRoster');

          // 3. Bulk fill + Undo
          quickGradeFillScores('perfect-all');
          const maxScore = parseFloat(document.getElementById('quick-grade-stat-max').textContent) || 100;
          if (origStudent.scores[targetSubId] !== maxScore) throw new Error('Bulk perfect-all did not apply maxScore');

          undoQuickGradeBulk();
          if (origStudent.scores[targetSubId] !== 17.5) throw new Error('Undo bulk did not restore previous score');

          // 4. Paste scores sequentially and verify + undo
          const pasteArea = document.getElementById('quick-grade-paste-textarea');
          pasteArea.value = '12\\n14';
          applyQuickGradePaste();
          if (origStudent.scores[targetSubId] !== 12) throw new Error('Sequential paste did not update first student');
          undoQuickGradeBulk();

          // 5. Stack Mode (enabled by default): search name -> Enter -> score -> Enter -> records score & returns focus to search
          const stackCheckbox = document.getElementById('quick-grade-stack-mode');
          const searchInput = document.getElementById('quick-grade-search');
          if (!stackCheckbox || !stackCheckbox.checked) throw new Error('Stack Mode should be enabled by default');
          searchInput.value = origStudent.id;
          onQuickGradeSearchInput(searchInput.value);
          searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
          const matchedInput = document.activeElement;
          if (!matchedInput || matchedInput.dataset.student !== origStudent.id) {
            throw new Error('Enter in Quick Grade search did not focus matching student score input');
          }
          matchedInput.value = '19';
          matchedInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
          if (origStudent.scores[targetSubId] !== 19) throw new Error('Enter on searched score did not record score');
          if (searchInput.value !== '') throw new Error('Stack Mode Enter did not clear search input');
          if (document.activeElement !== searchInput) throw new Error('Stack Mode Enter did not return focus to search input');

          // Restore original value and close
          origStudent.scores[targetSubId] = origVal;
          closeQuickGradeModal();
          if (dialog.hasAttribute('open')) throw new Error('Quick Grade dialog did not close');

          return true;
        })()`);
      } catch (err) {
        console.log('      Quick Grade check failed:', err.message);
        return false;
      }
    }],
    ['grading scale anchor locks and auto-interpolation calculate thresholds between anchors', () => {
      try {
        return window.__probe(`(() => {
          openGradingScaleModal();
          const scopeSelect = document.getElementById('grading-scale-scope-select');
          scopeSelect.value = '__default__';
          onGradingScaleScopeChange();

          const lockBtns = document.querySelectorAll('#grading-scale-inputs-container button[data-action="toggleGradingScaleAnchor"]');
          if (lockBtns.length !== 9) throw new Error('Expected 9 anchor lock buttons (1.00-3.00), got ' + lockBtns.length);

          // 1. Lock 3.00 and edit to 50 -> live-interpolates 1.00..2.75 from 100% ceiling
          toggleGradingScaleAnchor('3.00');
          updateGradingScaleItemMin('3.00', '50');
          const getMin = (g) => currentEditingScaleData.find(i => i.grade === g).min;
          if (getMin('1.00') !== 94.44) throw new Error('Expected 1.00=94.44, got ' + getMin('1.00'));
          if (getMin('2.00') !== 72.22) throw new Error('Expected 2.00=72.22, got ' + getMin('2.00'));
          if (getMin('2.75') !== 55.56) throw new Error('Expected 2.75=55.56, got ' + getMin('2.75'));
          if (getMin('INC') !== 30) throw new Error('INC should not be modified by interpolation, got ' + getMin('INC'));

          // 2. Lock 1.00=96 alongside 3.00=50 -> evenly spaces by 5.75
          toggleGradingScaleAnchor('1.00');
          updateGradingScaleItemMin('1.00', '96');
          if (getMin('1.25') !== 90.25) throw new Error('Expected 1.25=90.25, got ' + getMin('1.25'));
          if (getMin('2.00') !== 73) throw new Error('Expected 2.00=73, got ' + getMin('2.00'));
          if (getMin('2.75') !== 55.75) throw new Error('Expected 2.75=55.75, got ' + getMin('2.75'));

          // 3. Piecewise linear with 3 anchors: 1.00=95, 2.00=75, 3.00=50
          updateGradingScaleItemMin('1.00', '95');
          toggleGradingScaleAnchor('2.00');
          updateGradingScaleItemMin('2.00', '75');
          if (getMin('1.50') !== 85) throw new Error('Expected 1.50=85, got ' + getMin('1.50'));
          if (getMin('2.50') !== 62.5) throw new Error('Expected 2.50=62.5, got ' + getMin('2.50'));

          // 4. Conflicting anchors show error on explicit Auto-Calculate
          updateGradingScaleItemMin('2.00', '98');
          autoCalculateGradingScale();
          const errEl = document.getElementById('grading-scale-error-msg');
          if (!errEl || errEl.classList.contains('hidden')) throw new Error('Expected conflict error message to be visible');

          // 5. Clear anchors & restore default
          clearGradingScaleAnchors();
          const stillLocked = currentEditingScaleData.filter(i => i.anchored);
          if (stillLocked.length !== 0) throw new Error('clearGradingScaleAnchors did not unlock all anchors');
          restoreDefaultGradingScale();
          closeGradingScaleModal();
          return true;
        })()`);
      } catch (err) {
        console.log('      Grading scale anchor check failed:', err.message);
        return false;
      }
    }]
  ];

  let pass = 0;
  for (const [name, fn] of checks) {
    let ok = false;
    try { ok = !!fn(); } catch (e) { ok = false; }
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (ok) pass++;
  }

    console.log(`\n${pass}/${checks.length} smoke checks passed`);
  if (errors.length) {
    console.log(`\n${errors.length} console error(s):`);
    [...new Set(errors)].slice(0, 15).forEach(e => console.log('   ', e.slice(0, 200)));
  } else {
    console.log('no console errors during startup');
  }
  if (warnings.length) {
    console.log(`\n${warnings.length} warning(s):`);
    [...new Set(warnings)].slice(0, 10).forEach(w => console.log('   ', w.slice(0, 200)));
  }
  console.log('');
  // the radar checks above are SYNC validations; the jump itself runs on
  // requestAnimationFrame, so give it a macrotask before the final verdict.
  setTimeout(() => {
    const wrap = g('matrix-scroll-wrapper');
    if (!wrap) { console.log('  FAIL  radar jump completes on rAF (no matrix wrapper)'); process.exit(1); }
    const calls = [];
    const orig = wrap.scrollTo.bind(wrap);
    wrap.scrollTo = (opts) => { calls.push(opts || {}); return orig(opts); };
    const row = window.document.querySelector('#matrix-body tr[id^="row-"]');
    if (!row) { console.log('  FAIL  radar jump completes on rAF (no matrix row)'); process.exit(1); }
    const dateKey = row.id.replace(/^row-/, '');
    const errBefore = errors.length;
    window.jumpToMatrixDate(dateKey);
    // jumpToMatrixDate defers to a double rAF; settle one macrotask later
    setTimeout(() => {
      wrap.scrollTo = orig;
      const ok = errors.length === errBefore &&
        calls.some((c) => (typeof c.top === 'number' && c.top > 0) ||
                          (typeof c.left === 'number' && c.left > 0));
      console.log(`  ${ok ? 'PASS' : 'FAIL'}  radar jump completes on rAF and moves the viewport`);
      if (!ok) {
        console.log('      scrollTo calls seen:', JSON.stringify(calls).slice(0, 300));
      }
      const total = pass + (ok ? 1 : 0);
      console.log(`\n${total}/${checks.length + 1} smoke checks passed`);
      process.exit(errors.length ? 1 : (ok ? 0 : 1));
    }, 250);
  }, 500);
});

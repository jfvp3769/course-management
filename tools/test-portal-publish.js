/* ===========================================================================
 * Unit & integration verification for Student Portal Publisher & student.html
 * Run: node tools/test-portal-publish.js
 * ======================================================================== */
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');

function bootFacultyDom() {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const order = [...indexHtml.matchAll(/<script src="(src\/[^"]+)"><\/script>/g)].map(m => m[1]);
  const html = indexHtml
    .replace(/<script src="(tailwind|pdf)[^"]*"><\/script>/g, '')
    .replace(/<script src="src\/[^"]*"><\/script>/g, '')
    .replace(/<script>[\s\S]*?tailwind\.config[\s\S]*?<\/script>/, '');

  const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/' });
  const { window } = dom;
  for (const proto of [window.HTMLElement.prototype, window.Element.prototype]) {
    if (typeof proto.scrollTo !== 'function') proto.scrollTo = function () {};
    if (typeof proto.scrollBy !== 'function') proto.scrollBy = function () {};
  }
  if (typeof window.Element.prototype.scrollIntoView !== 'function') {
    window.Element.prototype.scrollIntoView = function () {};
  }
  window.tailwind = { config: {} };
  window.pdfjsLib = { GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.resolve() }) };
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

  const errors = [];
  window.addEventListener('error', (e) => errors.push(e.message));

  const probe = window.document.createElement('script');
  probe.textContent = 'window.__probe = (expr) => eval(expr);';
  window.document.body.appendChild(probe);

  for (const mod of order) {
    const el = window.document.createElement('script');
    el.textContent = fs.readFileSync(path.join(ROOT, mod), 'utf8');
    window.document.body.appendChild(el);
  }
  assert.strictEqual(errors.length, 0, 'Faculty boot errors: ' + errors.join('; '));
  return window;
}

const win = bootFacultyDom();
let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  PASS ', name);
}

// 1. Tie-handling & mid-rank percentile
test('computeScoreRanking handles ties with competition rank and mid-rank percentile', () => {
  const scores = [100, 100, 80, 70, 60];
  const r100 = win.computeScoreRanking(100, scores);
  const r80 = win.computeScoreRanking(80, scores);
  const r60 = win.computeScoreRanking(60, scores);

  assert.strictEqual(r100.rank, 1);
  assert.strictEqual(r100.total, 5);
  assert.strictEqual(r100.percentile, 80.0); // (3 + 0.5*2)/5 * 100
  assert.strictEqual(r80.rank, 3);
  assert.strictEqual(r80.percentile, 50.0); // (2 + 0.5*1)/5 * 100
  assert.strictEqual(r60.rank, 5);
  assert.strictEqual(r60.percentile, 10.0); // (0 + 0.5*1)/5 * 100
});

// 2. Cohort aggregate stats
test('computeCohortStats computes mean, median, quartiles, min, max accurately', () => {
  const stats = win.computeCohortStats([60, 70, 80, 90, 100]);
  assert.strictEqual(stats.count, 5);
  assert.strictEqual(stats.mean, 80);
  assert.strictEqual(stats.median, 80);
  assert.strictEqual(stats.p25, 70);
  assert.strictEqual(stats.p75, 90);
  assert.strictEqual(stats.min, 60);
  assert.strictEqual(stats.max, 100);
});

// 3. Multi-section publish payload + DRP exclusion + zero private notes leakage
test('buildPortalPublishPayloads computes section & subject-wide percentiles and excludes DRP/WDRW from ranking', () => {
  // Seed private note to confirm it is never included in payload
  win.localStorage.setItem('FACULTY_STUDENT_NOTES', JSON.stringify({
    '2022-0509': [{ text: 'SECRET PRIVATE ADVISING NOTE', date: '2026-12-01' }]
  }));

  // Mark one student in CVE111 - B15.1 as DRP
  const roster = win.__probe('studentRoster');
  const b15 = roster.filter(s => s.section === 'CVE111 - B15.1');
  assert(b15.length >= 5, 'Expected at least 5 seed students in CVE111 - B15.1');
  b15[0].statusOverride = 'DRP';

  const payload = win.buildPortalPublishPayloads(['CVE111 - B15.1', 'CVE111 - E15'], {
    showPercentile: true,
    showExactRank: true,
    showClassAvg: true,
    minCohortSize: 5
  });

  assert.strictEqual(payload.sections.length, 2);
  const b15Sec = payload.sections.find(s => s.section_key === 'CVE111 - B15.1');
  assert(b15Sec.subject_stats && b15Sec.subject_stats.sectionCount >= 2, 'Expected subject_stats for multi-section CVE111');
  assert.strictEqual(b15Sec.section_stats.overall.count, b15.length - 1, 'DRP student must be excluded from active cohort count');

  const b15Rows = payload.recordsBySection['CVE111 - B15.1'];
  const drpRow = b15Rows.find(r => r.student_id_number === b15[0].id);
  const activeRow = b15Rows.find(r => r.student_id_number === b15[1].id);

  assert.strictEqual(drpRow.section_rank, null, 'DRP student should not receive a numeric rank');
  assert.strictEqual(drpRow.section_percentile, null, 'DRP student should not receive a percentile');
  assert(activeRow.section_rank >= 1, 'Active student should have section_rank');
  assert(activeRow.subject_total > activeRow.section_total, 'Subject-wide cohort should be larger than single section');
  assert(activeRow.activity_rankings.activities.sub_quiz_1.section.percentile >= 0, 'Activity section percentile present');
  assert(activeRow.activity_rankings.activities.sub_quiz_1.subject.percentile >= 0, 'Activity subject-wide percentile present');

  // Verify zero leakage of private notes anywhere in serialized payload
  const serialized = JSON.stringify(payload);
  assert(!serialized.includes('SECRET PRIVATE ADVISING NOTE'), 'Private faculty notes must never appear in publish payload');

  // Restore statusOverride
  delete b15[0].statusOverride;
});

// 4. Small-cohort privacy guard
test('buildPortalPublishPayloads hides rankings when cohort size is below minCohortSize', () => {
  const payload = win.buildPortalPublishPayloads(['CVE155 - I15'], {
    showPercentile: true,
    showExactRank: true,
    showClassAvg: true,
    minCohortSize: 999
  });
  const rows = payload.recordsBySection['CVE155 - I15'];
  assert(rows.length > 0);
  rows.forEach(r => {
    assert.strictEqual(r.section_rank, null);
    assert.strictEqual(r.section_percentile, null);
  });
});

// 5. student.html boots and renders mocked student dashboard cleanly
test('student.html renders authenticated student dashboard and switches section/subject scope cleanly', async () => {
  const samplePayload = win.buildPortalPublishPayloads(['CVE111 - B15.1'], {
    showPercentile: true,
    showExactRank: true,
    showClassAvg: true,
    minCohortSize: 5
  });
  const sec = samplePayload.sections[0];
  const rec = Object.assign({}, samplePayload.recordsBySection['CVE111 - B15.1'][0], {
    id: 'rec-1',
    section_id: 'sec-1',
    published_at: new Date().toISOString(),
    published_sections: Object.assign({ id: 'sec-1', published_at: new Date().toISOString() }, sec)
  });

  const studentHtml = fs.readFileSync(path.join(ROOT, 'student.html'), 'utf8')
    .replace(/<script src="tailwind\.cdn\.js"><\/script>/, '')
    .replace(/<script>[\s\S]*?tailwind\.config[\s\S]*?<\/script>/, '')
    .replace(/<script src="src\/student\/[^"]+"><\/script>/g, '');

  const sdom = new JSDOM(studentHtml, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/student.html' });
  const swin = sdom.window;
  swin.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

  // Mock Supabase SDK before loading student scripts
  swin.supabase = {
    createClient: () => ({
      auth: {
        getSession: async () => ({ data: { session: { user: { email: rec.student_email } } } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        signOut: async () => ({})
      },
      from: (table) => {
        if (table === 'faculty_accounts') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null })
              })
            })
          };
        }
        return {
          select: () => ({
            order: async () => ({ data: [rec], error: null })
          })
        };
      }
    })
  };

  const sErrors = [];
  swin.addEventListener('error', (e) => sErrors.push(e.message));

  ['src/student/supabase-config.js', 'src/student/student-app.js'].forEach(file => {
    const el = swin.document.createElement('script');
    el.textContent = fs.readFileSync(path.join(ROOT, file), 'utf8');
    swin.document.body.appendChild(el);
  });

  swin.document.dispatchEvent(new swin.Event('DOMContentLoaded'));
  await new Promise(r => setTimeout(r, 80));

  assert.strictEqual(sErrors.length, 0, 'student.html errors: ' + sErrors.join('; '));
  const dashHtml = swin.document.getElementById('sp-dashboard-view').innerHTML;
  assert(dashHtml.includes(rec.first_name), 'Dashboard should display student first name');
  assert(dashHtml.includes(sec.course_code), 'Dashboard should display course code');
  assert(dashHtml.includes('%ile'), 'Dashboard should render percentile badges');
  assert(dashHtml.includes('All CVE111'), 'Dashboard should show Subject-Wide toggle for multi-section subject');

  // Verify Ask Prof button and composer modal
  const askBtn = swin.document.getElementById('sp-ask-prof-btn');
  const askDialog = swin.document.getElementById('sp-ask-prof-dialog');
  assert(askBtn && !askBtn.classList.contains('hidden'), 'Ask Prof button should be visible on dashboard');
  assert(askDialog, 'Ask Prof dialog should exist in student.html');

  // jsdom does not implement HTMLDialogElement.showModal natively
  let modalOpened = false;
  askDialog.showModal = () => { modalOpened = true; askDialog.setAttribute('open', ''); };
  askDialog.close = () => { askDialog.removeAttribute('open'); };

  let openedUrl = '';
  swin.open = (url) => { openedUrl = url; return null; };

  askBtn.click();
  assert.strictEqual(modalOpened, true, 'Clicking Ask Prof should open modal via showModal()');
  assert.strictEqual(
    swin.document.getElementById('sp-ask-recipient').textContent,
    'johnfrancis.pedroso@msugensan.edu.ph',
    'Recipient should default to instructor email'
  );
  assert(
    swin.document.getElementById('sp-ask-subject-preview').textContent.includes(sec.course_code),
    'Auto-filled subject should include course code'
  );
  const activityOptions = swin.document.getElementById('sp-ask-activity').querySelectorAll('option');
  assert(activityOptions.length > 1, 'Activity dropdown should list graded activities from course');

  swin.document.getElementById('sp-ask-message').value = 'Could you please recheck my Quiz 1 score?';
  swin.document.getElementById('sp-ask-gmail-btn').click();
  assert(
    openedUrl.startsWith('https://mail.google.com/mail/?view=cm&fs=1&to=johnfrancis.pedroso%40msugensan.edu.ph'),
    'Gmail button should open pre-filled Gmail compose URL'
  );
  assert(
    openedUrl.includes(encodeURIComponent('Could you please recheck my Quiz 1 score?')),
    'Gmail compose URL should include student message'
  );
});

setTimeout(() => {
  console.log(`\n${passed}/${passed} student portal checks passed`);
}, 150);

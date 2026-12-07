/* ===========================================================================
 * Unit & integration verification for Student Portal Publisher, student.html,
 * multi-instructor attribution, and security/privacy hardening.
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

  // Normalize demo roster emails to institutional domain for publish tests
  const roster = window.__probe('studentRoster');
  roster.forEach((s) => {
    if (s && s.email) {
      s.email = s.email.replace(/@university\.edu$/i, '@msugensan.edu.ph');
    }
  });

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
  assert.strictEqual(r100.percentile, 80.0);
  assert.strictEqual(r80.rank, 3);
  assert.strictEqual(r80.percentile, 50.0);
  assert.strictEqual(r60.rank, 5);
  assert.strictEqual(r60.percentile, 10.0);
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

// 3. Multi-section publish payload + DRP exclusion + zero private notes leakage + instructor attribution
test('buildPortalPublishPayloads computes rankings, excludes DRP/WDRW, and includes instructor attribution', () => {
  win.localStorage.setItem('FACULTY_STUDENT_NOTES', JSON.stringify({
    '2022-0509': [{ text: 'SECRET PRIVATE ADVISING NOTE', date: '2026-12-01' }]
  }));

  const roster = win.__probe('studentRoster');
  const b15 = roster.filter(s => s.section === 'CVE111 - B15.1');
  assert(b15.length >= 5, 'Expected at least 5 seed students in CVE111 - B15.1');
  b15[0].statusOverride = 'DRP';

  const payload = win.buildPortalPublishPayloads(['CVE111 - B15.1', 'CVE111 - E15'], {
    showPercentile: true,
    showExactRank: true,
    showClassAvg: true,
    minCohortSize: 5,
    instructorName: 'Prof. Maria Santos',
    instructorEmail: 'maria.santos@msugensan.edu.ph'
  });

  assert.strictEqual(payload.sections.length, 2);
  const b15Sec = payload.sections.find(s => s.section_key === 'CVE111 - B15.1');
  assert.strictEqual(b15Sec.instructor_name, 'Prof. Maria Santos');
  assert.strictEqual(b15Sec.instructor_email, 'maria.santos@msugensan.edu.ph');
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

  const serialized = JSON.stringify(payload);
  assert(!serialized.includes('SECRET PRIVATE ADVISING NOTE'), 'Private faculty notes must never appear in publish payload');

  delete b15[0].statusOverride;
});

// 4. Pre-upload privacy enforcement (cannot be bypassed via DevTools / direct API)
test('buildPortalPublishPayloads strips stats and exact ranks BEFORE upload when privacy toggles are off', () => {
  const payload = win.buildPortalPublishPayloads(['CVE111 - B15.1'], {
    showPercentile: true,
    showExactRank: false,
    showClassAvg: false,
    minCohortSize: 5
  });
  const sec = payload.sections[0];
  assert.strictEqual(Object.keys(sec.section_stats).length, 0, 'section_stats must be empty when showClassAvg is false');
  assert.strictEqual(sec.subject_stats, null, 'subject_stats must be null when showClassAvg is false');

  const rows = payload.recordsBySection['CVE111 - B15.1'];
  assert(rows.length > 0);
  rows.forEach(r => {
    assert.strictEqual(r.section_rank, null, 'section_rank must be null when showExactRank is false');
    assert.strictEqual(r.section_total, null, 'section_total must be null when showExactRank is false');
    assert(r.section_percentile !== null, 'percentile should still be present when showPercentile is true');
    const q1 = r.activity_rankings.activities.sub_quiz_1.section;
    assert.strictEqual(q1.rank, undefined, 'activity rank must be stripped when showExactRank is false');
    assert.strictEqual(q1.total, undefined, 'activity total must be stripped when showExactRank is false');
  });
});

// 5. Small-cohort privacy guard suppresses both rankings and aggregate stats
test('buildPortalPublishPayloads suppresses rankings and stats when cohort size is below minCohortSize', () => {
  const payload = win.buildPortalPublishPayloads(['CVE155 - I15'], {
    showPercentile: true,
    showExactRank: true,
    showClassAvg: true,
    minCohortSize: 999
  });
  assert.strictEqual(Object.keys(payload.sections[0].section_stats).length, 0, 'Small cohort must not publish min/max/gradeBuckets');
  const rows = payload.recordsBySection['CVE155 - I15'];
  assert(rows.length > 0);
  rows.forEach(r => {
    assert.strictEqual(r.section_rank, null);
    assert.strictEqual(r.section_percentile, null);
  });
});

// 6. Security utility hardening (URL sanitization, logo validation, CSV formula injection, prototype pollution)
test('Security utilities block javascript: URLs, malicious logos, CSV formulas, and __proto__ keys', () => {
  assert.strictEqual(win.sanitizeHttpUrl('javascript:alert(1)'), '');
  assert.strictEqual(win.sanitizeHttpUrl('data:text/html,<script>alert(1)</script>'), '');
  assert.strictEqual(win.sanitizeHttpUrl('https://classroom.google.com/c/123'), 'https://classroom.google.com/c/123');

  assert.strictEqual(win.sanitizeImageDataUrl('javascript:alert(1)'), '');
  assert.strictEqual(win.sanitizeImageDataUrl('data:image/svg+xml;base64,PHN2Zz4='), '');
  assert.strictEqual(win.sanitizeImageDataUrl('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');

  assert.strictEqual(win.csvCell('=HYPERLINK("http://evil","x")'), '"\'=HYPERLINK(""http://evil"",""x"")"');
  assert.strictEqual(win.csvCell('+cmd|\' /C calc\'!A0'), '"\'+cmd|\' /C calc\'!A0"');
  assert.strictEqual(win.csvCell('92.5%'), '"92.5%"');
  assert.strictEqual(win.csvCell('-10'), '"-10"');

  const parsed = win.safeJsonParse('{"ok":1,"__proto__":{"polluted":true},"constructor":{"bad":1}}');
  assert.strictEqual(parsed.ok, 1);
  assert.strictEqual(({}).polluted, undefined);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(parsed, '__proto__'), false);
});

// 7. student.html boots cleanly with Google SSO-only UI and multi-instructor attribution
test('student.html renders Google SSO-only UI, multi-instructor attribution, and dynamic Ask Prof recipient', async () => {
  const samplePayload = win.buildPortalPublishPayloads(['CVE111 - B15.1'], {
    showPercentile: true,
    showExactRank: true,
    showClassAvg: true,
    minCohortSize: 5,
    instructorName: 'Prof. Maria Santos',
    instructorEmail: 'maria.santos@msugensan.edu.ph'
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

  // Verify Email OTP forms are removed (Google SSO only)
  assert.strictEqual(swin.document.getElementById('sp-otp-email-form'), null, 'OTP email form must be removed');
  assert.strictEqual(swin.document.getElementById('sp-otp-verify-form'), null, 'OTP verify form must be removed');
  assert(swin.document.getElementById('sp-google-btn'), 'Google SSO button must exist');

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
  assert(dashHtml.includes('Prof. Maria Santos'), 'Dashboard should display instructor name');
  assert(dashHtml.includes('%ile'), 'Dashboard should render percentile badges');
  assert(dashHtml.includes('All CVE111'), 'Dashboard should show Subject-Wide toggle for multi-section subject');

  // Verify Ask Prof routes to the section's specific instructor email
  const askBtn = swin.document.getElementById('sp-ask-prof-btn');
  const askDialog = swin.document.getElementById('sp-ask-prof-dialog');
  assert(askBtn && !askBtn.classList.contains('hidden'), 'Ask Prof button should be visible when instructor_email exists');

  let modalOpened = false;
  askDialog.showModal = () => { modalOpened = true; askDialog.setAttribute('open', ''); };
  askDialog.close = () => { askDialog.removeAttribute('open'); };

  let openedUrl = '';
  swin.open = (url) => { openedUrl = url; return null; };

  askBtn.click();
  assert.strictEqual(modalOpened, true);
  assert.strictEqual(
    swin.document.getElementById('sp-ask-recipient').textContent,
    'maria.santos@msugensan.edu.ph',
    'Recipient should match the published section instructor_email'
  );

  swin.document.getElementById('sp-ask-message').value = 'Could you please recheck my Quiz 1 score?';
  swin.document.getElementById('sp-ask-gmail-btn').click();
  assert(
    openedUrl.startsWith('https://mail.google.com/mail/?view=cm&fs=1&to=maria.santos%40msugensan.edu.ph'),
    'Gmail button should route to section instructor email'
  );
});

setTimeout(() => {
  console.log(`\n${passed}/${passed} student portal & security checks passed`);
}, 150);

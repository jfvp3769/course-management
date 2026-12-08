/*
 * Verification suite for Faculty Access Gate (instructor-only dashboard lock).
 * Runs in jsdom with mocked Supabase clients to assert students and
 * unauthorized accounts can never open or unlock index.html.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');

function createHarness(mockSb) {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const html = indexHtml
    .replace(/<script src="(tailwind|pdf)[^"]*"><\/script>/g, '')
    .replace(/<script src="src\/[^"]*"><\/script>/g, '')
    .replace(/<script>[\s\S]*?tailwind\.config[\s\S]*?<\/script>/, '');

  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'https://grade-dashboard.pages.dev/'
  });
  const { window } = dom;
  window.__TEST_FORCE_FACULTY_GATE__ = true;
  window.getPortalSupabaseClient = async () => mockSb;
  window.isAllowedInstitutionalEmail = (em) => /^[^\s@]+@msugensan\.edu\.ph$/i.test(String(em || '').trim().toLowerCase());
  window.getStudentPortalUrl = () => 'https://grade-dashboard.pages.dev/student';

  const gateCode = fs.readFileSync(path.join(ROOT, 'src/features/faculty-gate.js'), 'utf8');
  const scriptEl = window.document.createElement('script');
  scriptEl.textContent = gateCode;
  window.document.body.appendChild(scriptEl);

  return window;
}

function makeMockSb({ user = null, facultyRow = null, facultyErr = null }) {
  let signOutCount = 0;
  return {
    get signOutCount() { return signOutCount; },
    auth: {
      async getSession() {
        return { data: { session: user ? { user } : null }, error: null };
      },
      async signOut() {
        signOutCount++;
        return { error: null };
      },
      async signInWithOAuth() {
        return { error: null };
      }
    },
    from(table) {
      return {
        select() {
          return {
            eq() {
              return {
                async maybeSingle() {
                  if (table !== 'faculty_accounts') return { data: null, error: null };
                  return { data: facultyRow, error: facultyErr };
                }
              };
            }
          };
        }
      };
    }
  };
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function runTests() {
  const cases = [
    ['unauthenticated visitor stays locked and sees sign-in + student portal link', async () => {
      const sb = makeMockSb({ user: null });
      const win = createHarness(sb);
      let booted = false;
      const res = await win.FacultyGate.ensureAccess(() => { booted = true; });
      assert(res.allowed === false && res.reason === 'unauthenticated', 'expected unauthenticated denial');
      assert(booted === false, 'startApp must not boot for unauthenticated visitor');
      assert(win.document.documentElement.getAttribute('data-faculty-locked') === 'true', 'html must stay locked');
      assert(!win.document.getElementById('faculty-gate-signin').classList.contains('hidden'), 'signin view must be visible');
      const link = win.document.querySelector('#faculty-gate-signin [data-faculty-gate-student-link]');
      assert(link && link.getAttribute('href') === './student.html', 'student portal link must point to ./student.html');
    }],
    ['student @msugensan.edu.ph account is signed out, blocked, and redirected to Student Portal', async () => {
      const sb = makeMockSb({
        user: { id: 'stu-1', email: 'juan.delacruz@msugensan.edu.ph' },
        facultyRow: null
      });
      const win = createHarness(sb);
      let booted = false;
      const res = await win.FacultyGate.ensureAccess(() => { booted = true; });
      assert(res.allowed === false && res.reason === 'not_faculty', 'expected not_faculty denial');
      assert(sb.signOutCount === 1, 'student session must be signed out immediately');
      assert(booted === false, 'startApp must not boot for student');
      assert(win.document.documentElement.getAttribute('data-faculty-locked') === 'true', 'html must stay locked');
      assert(!win.document.getElementById('faculty-gate-denied').classList.contains('hidden'), 'denied view must be visible');
      assert(win.document.getElementById('faculty-gate-denied-email').textContent === 'juan.delacruz@msugensan.edu.ph', 'student email should be displayed');
    }],
    ['non-institutional external email is signed out and blocked', async () => {
      const sb = makeMockSb({
        user: { id: 'ext-1', email: 'random@gmail.com' },
        facultyRow: null
      });
      const win = createHarness(sb);
      let booted = false;
      const res = await win.FacultyGate.ensureAccess(() => { booted = true; });
      assert(res.allowed === false && res.reason === 'non_institutional', 'expected non_institutional denial');
      assert(sb.signOutCount === 1, 'external account must be signed out');
      assert(booted === false, 'startApp must not boot for external account');
      assert(win.document.documentElement.getAttribute('data-faculty-locked') === 'true', 'html must stay locked');
    }],
    ['deactivated faculty account (is_active=false) is signed out and blocked', async () => {
      const sb = makeMockSb({
        user: { id: 'fac-old', email: 'former.prof@msugensan.edu.ph' },
        facultyRow: { email: 'former.prof@msugensan.edu.ph', is_active: false, role: 'faculty' }
      });
      const win = createHarness(sb);
      let booted = false;
      const res = await win.FacultyGate.ensureAccess(() => { booted = true; });
      assert(res.allowed === false && res.reason === 'inactive_faculty', 'expected inactive_faculty denial');
      assert(sb.signOutCount === 1, 'inactive faculty must be signed out');
      assert(booted === false, 'startApp must not boot for inactive faculty');
      assert(win.document.documentElement.getAttribute('data-faculty-locked') === 'true', 'html must stay locked');
    }],
    ['active allowlisted faculty unlocks dashboard and sign-out re-locks it', async () => {
      const sb = makeMockSb({
        user: { id: 'fac-1', email: 'johnfrancis.pedroso@msugensan.edu.ph' },
        facultyRow: { email: 'johnfrancis.pedroso@msugensan.edu.ph', is_active: true, role: 'admin' }
      });
      const win = createHarness(sb);
      let booted = 0;
      const res = await win.FacultyGate.ensureAccess(() => { booted++; });
      assert(res.allowed === true, 'active faculty must be allowed');
      assert(booted === 1, 'startApp must boot once for active faculty');
      assert(win.document.documentElement.getAttribute('data-faculty-locked') === null, 'lock attribute must be removed');
      assert(win.document.getElementById('faculty-access-gate').classList.contains('hidden'), 'gate overlay must be hidden');
      assert(win.localStorage.getItem('FACULTY_GATE_VERIFIED_GRANT_V1') !== null, 'offline grant should be saved');

      // Signing out must immediately re-lock and clear offline grant
      win.FacultyGate.onFacultySignedOut();
      assert(win.document.documentElement.getAttribute('data-faculty-locked') === 'true', 'sign-out must re-lock dashboard');
      assert(!win.document.getElementById('faculty-access-gate').classList.contains('hidden'), 'gate overlay must reappear on sign-out');
      assert(win.localStorage.getItem('FACULTY_GATE_VERIFIED_GRANT_V1') === null, 'offline grant must be cleared on sign-out');
    }]
  ];

  let passed = 0;
  for (const [name, fn] of cases) {
    try {
      await fn();
      console.log(`  PASS  ${name}`);
      passed++;
    } catch (err) {
      console.log(`  FAIL  ${name}\n        ${err.message}`);
    }
  }
  console.log(`\n${passed}/${cases.length} faculty gate checks passed`);
  process.exit(passed === cases.length ? 0 : 1);
}

runTests();

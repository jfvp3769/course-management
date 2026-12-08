/* ===========================================================================
 * FACULTY ACCESS GATE (INSTRUCTOR-ONLY ROUTE PROTECTION)
 * ---------------------------------------------------------------------------
 * Prevents students and unauthorized accounts from opening or interacting
 * with the Instructor Dashboard (index.html) on hosted HTTP(S) origins.
 *
 * Security & UX flow:
 *   1. index.html sets `data-faculty-locked="true"` on <html> before paint so
 *      the instructor shell never flashes to unauthenticated or student users.
 *   2. bootstrap.js waits for FacultyGate.ensureAccess(startApp) before
 *      loading state, rendering tables, or binding event listeners.
 *   3. Verifies a Google Workspace SSO session (`@msugensan.edu.ph`) in the
 *      isolated `faculty` Supabase auth scope against `public.faculty_accounts`
 *      (enforced by Postgres RLS + `is_active = true`).
 *   4. Non-faculty / student accounts are immediately signed out of the
 *      faculty scope and shown an Instructor-Only screen with a direct link
 *      to the Student Portal (`student.html`).
 *   5. Previously verified instructors retain offline PWA access when offline,
 *      with automatic background re-verification once back online.
 *   6. Local `file://` usage (where Google OAuth is unavailable) and automated
 *      jsdom smoke tests bypass the gate unless explicitly forced in tests.
 * ======================================================================== */

(function () {
  'use strict';

  const FACULTY_GATE_VERIFIED_KEY = 'FACULTY_GATE_VERIFIED_GRANT_V1';
  const OFFLINE_GRANT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

  let _gateUnlocked = false;
  let _appBooted = false;
  let _bootCallback = null;
  let _onlineReverifyBound = false;
  let _eventsBound = false;

  function isJsdomEnvironment() {
    try {
      return typeof navigator !== 'undefined' && /\bjsdom\b/i.test(navigator.userAgent || '');
    } catch (_) {
      return false;
    }
  }

  function isGateEnabled() {
    try {
      if (typeof window === 'undefined' || !window.location) return false;
      if (window.__TEST_FORCE_FACULTY_GATE__ === true) return true;
      if (window.location.protocol === 'file:') return false;
      if (isJsdomEnvironment()) return false;
      return true;
    } catch (_) {
      return false;
    }
  }

  function getStudentPortalHref() {
    try {
      if (typeof window !== 'undefined' && window.STUDENT_PORTAL_URL_OVERRIDE) {
        return String(window.STUDENT_PORTAL_URL_OVERRIDE);
      }
      if (typeof window !== 'undefined' && window.location && window.location.protocol !== 'file:') {
        return './student.html';
      }
    } catch (_) {}
    return typeof getStudentPortalUrl === 'function'
      ? getStudentPortalUrl()
      : 'https://grade-dashboard.pages.dev/student';
  }

  function readOfflineFacultyGrant() {
    try {
      const raw = localStorage.getItem(FACULTY_GATE_VERIFIED_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      if (!parsed.userId || !parsed.email || !parsed.verifiedAt) return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function writeOfflineFacultyGrant(user) {
    if (!user || !user.id || !user.email) return;
    try {
      localStorage.setItem(FACULTY_GATE_VERIFIED_KEY, JSON.stringify({
        userId: String(user.id),
        email: String(user.email).trim().toLowerCase(),
        verifiedAt: Date.now()
      }));
    } catch (_) {}
  }

  function clearOfflineFacultyGrant() {
    try {
      localStorage.removeItem(FACULTY_GATE_VERIFIED_KEY);
    } catch (_) {}
  }

  function hasValidOfflineFacultyGrant(user) {
    if (!user || !user.id || !user.email) return false;
    const grant = readOfflineFacultyGrant();
    if (!grant) return false;
    const email = String(user.email).trim().toLowerCase();
    if (grant.userId !== String(user.id) || grant.email !== email) return false;
    const age = Date.now() - Number(grant.verifiedAt || 0);
    return age >= 0 && age <= OFFLINE_GRANT_MAX_AGE_MS;
  }

  function extractGateOAuthError() {
    try {
      const searchParams = new URLSearchParams(window.location.search || '');
      const hashStr = String(window.location.hash || '').replace(/^#/, '');
      const hashParams = new URLSearchParams(hashStr);
      const errCode = searchParams.get('error') || hashParams.get('error') || '';
      const errDesc = searchParams.get('error_description') || hashParams.get('error_description') || '';
      if (!errCode && !errDesc) return '';
      return String(errDesc || errCode).replace(/\+/g, ' ').trim() || 'Google Sign-In could not be completed.';
    } catch (_) {
      return '';
    }
  }

  function cleanAuthParamsFromUrl() {
    try {
      if (window.history && typeof window.history.replaceState === 'function') {
        const search = window.location.search || '';
        const hash = window.location.hash || '';
        if (/[?&](code|error|error_description)=/.test(search) || /(access_token|error)=/.test(hash)) {
          window.history.replaceState({}, document.title, window.location.pathname);
        }
      }
    } catch (_) {}
  }

  function setGateState(view, options = {}) {
    const gate = document.getElementById('faculty-access-gate');
    if (!gate) return;

    gate.classList.remove('hidden');

    const checkingEl = document.getElementById('faculty-gate-checking');
    const signinEl = document.getElementById('faculty-gate-signin');
    const deniedEl = document.getElementById('faculty-gate-denied');
    const offlineEl = document.getElementById('faculty-gate-offline');

    if (checkingEl) checkingEl.classList.toggle('hidden', view !== 'checking');
    if (signinEl) signinEl.classList.toggle('hidden', view !== 'signin');
    if (deniedEl) deniedEl.classList.toggle('hidden', view !== 'denied');
    if (offlineEl) offlineEl.classList.toggle('hidden', view !== 'offline');

    const studentHref = getStudentPortalHref();
    gate.querySelectorAll('[data-faculty-gate-student-link]').forEach((a) => {
      a.setAttribute('href', studentHref);
    });

    const alertEl = document.getElementById('faculty-gate-alert');
    if (alertEl) {
      if (options.alertMessage) {
        const tone = options.alertTone || 'info';
        const toneCls = tone === 'error'
          ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
          : 'bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-200 border-blue-200 dark:border-blue-800';
        alertEl.className = `p-3 rounded-xl text-xs font-medium border ${toneCls}`;
        alertEl.textContent = options.alertMessage;
        alertEl.classList.remove('hidden');
      } else {
        alertEl.textContent = '';
        alertEl.classList.add('hidden');
      }
    }

    if (view === 'denied') {
      const titleEl = document.getElementById('faculty-gate-denied-title');
      const msgEl = document.getElementById('faculty-gate-denied-message');
      const emailEl = document.getElementById('faculty-gate-denied-email');
      if (titleEl) {
        titleEl.textContent = options.title || 'Instructor Access Only';
      }
      if (msgEl) {
        msgEl.textContent = options.message ||
          'Students cannot access the Instructor Dashboard. Please open the Student Portal to view your grades and class standing.';
      }
      if (emailEl) {
        if (options.email) {
          emailEl.textContent = options.email;
          emailEl.classList.remove('hidden');
        } else {
          emailEl.textContent = '';
          emailEl.classList.add('hidden');
        }
      }
    }
  }

  function lockDashboard(view = 'signin', options = {}) {
    _gateUnlocked = false;
    document.documentElement.setAttribute('data-faculty-locked', 'true');
    setGateState(view, options);
  }

  function unlockDashboard() {
    _gateUnlocked = true;
    document.documentElement.removeAttribute('data-faculty-locked');
    const gate = document.getElementById('faculty-access-gate');
    if (gate) gate.classList.add('hidden');

    if (!_appBooted && typeof _bootCallback === 'function') {
      _appBooted = true;
      _bootCallback();
    }
  }

  async function triggerGoogleSignIn() {
    const btn = document.getElementById('faculty-gate-google-btn');
    if (btn) btn.disabled = true;
    try {
      const sb = await getPortalSupabaseClient({ scope: 'faculty' });
      const allowedDomain = (typeof ALLOWED_STUDENT_EMAIL_DOMAIN === 'string')
        ? ALLOWED_STUDENT_EMAIL_DOMAIN
        : 'msugensan.edu.ph';
      const redirectTo = window.location.href.split('#')[0].split('?')[0];
      const { error } = await sb.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
          queryParams: {
            hd: allowedDomain,
            prompt: 'select_account'
          }
        }
      });
      if (error) throw error;
    } catch (err) {
      if (btn) btn.disabled = false;
      setGateState('signin', {
        alertTone: 'error',
        alertMessage: (err && err.message) ? err.message : 'Could not start Google Sign-In. Please try again.'
      });
    }
  }

  function bindGateEvents() {
    if (_eventsBound) return;
    _eventsBound = true;

    const googleBtn = document.getElementById('faculty-gate-google-btn');
    if (googleBtn) {
      googleBtn.addEventListener('click', () => {
        triggerGoogleSignIn();
      });
    }

    const switchBtn = document.getElementById('faculty-gate-switch-account-btn');
    if (switchBtn) {
      switchBtn.addEventListener('click', () => {
        triggerGoogleSignIn();
      });
    }

    const retryBtn = document.getElementById('faculty-gate-retry-btn');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        verifyFacultySession({ isRetry: true });
      });
    }
  }

  function scheduleOnlineReverification() {
    if (_onlineReverifyBound || typeof window === 'undefined') return;
    _onlineReverifyBound = true;
    window.addEventListener('online', () => {
      if (_gateUnlocked) {
        verifyFacultySession({ background: true });
      }
    });
  }

  async function verifyFacultySession(options = {}) {
    const background = Boolean(options && options.background);
    const oauthError = background ? '' : extractGateOAuthError();

    if (!background) {
      lockDashboard('checking');
    }

    try {
      const sb = await getPortalSupabaseClient({ scope: 'faculty' });
      const { data: { session }, error: sessionError } = await sb.auth.getSession();

      if (sessionError) throw sessionError;

      const user = session && session.user ? session.user : null;
      if (!user || !user.email) {
        clearOfflineFacultyGrant();
        cleanAuthParamsFromUrl();
        lockDashboard('signin', oauthError
          ? { alertTone: 'error', alertMessage: oauthError }
          : {});
        return { allowed: false, reason: 'unauthenticated' };
      }

      const email = String(user.email).trim().toLowerCase();
      const allowedDomain = (typeof ALLOWED_STUDENT_EMAIL_DOMAIN === 'string')
        ? ALLOWED_STUDENT_EMAIL_DOMAIN
        : 'msugensan.edu.ph';

      const isInstitutional = (typeof isAllowedInstitutionalEmail === 'function')
        ? isAllowedInstitutionalEmail(email)
        : /^[^\s@]+@msugensan\.edu\.ph$/i.test(email);

      if (!isInstitutional) {
        clearOfflineFacultyGrant();
        try { await sb.auth.signOut(); } catch (_) {}
        cleanAuthParamsFromUrl();
        lockDashboard('denied', {
          title: 'Access Restricted',
          email,
          message: `Only authorized @${allowedDomain} faculty accounts can open the Instructor Dashboard. Students and external accounts are not permitted.`
        });
        return { allowed: false, reason: 'non_institutional' };
      }

      // Offline fast-path: ONLY allowed if this browser already passed online
      // faculty_accounts verification for this exact user session.
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (hasValidOfflineFacultyGrant(user)) {
          scheduleOnlineReverification();
          unlockDashboard();
          return { allowed: true, offline: true };
        }
        lockDashboard('offline');
        return { allowed: false, reason: 'offline_unverified' };
      }

      const { data: allowRow, error: allowErr } = await sb
        .from('faculty_accounts')
        .select('email, display_name, role, is_active')
        .eq('email', email)
        .maybeSingle();

      if (allowErr) {
        // Network/transient failure while offline: honor prior verified grant only
        if (hasValidOfflineFacultyGrant(user)) {
          scheduleOnlineReverification();
          unlockDashboard();
          return { allowed: true, offline: true };
        }
        throw allowErr;
      }

      if (!allowRow) {
        // Verified @msugensan.edu.ph user who is NOT in faculty_accounts (i.e. a student)
        clearOfflineFacultyGrant();
        try { await sb.auth.signOut(); } catch (_) {}
        cleanAuthParamsFromUrl();
        lockDashboard('denied', {
          title: 'Instructor Access Only',
          email,
          message: 'This account is not registered as an authorized instructor. Students cannot access the Instructor Dashboard—please use the Student Portal to view your grades and class standing.'
        });
        return { allowed: false, reason: 'not_faculty' };
      }

      if (allowRow.is_active === false) {
        clearOfflineFacultyGrant();
        try { await sb.auth.signOut(); } catch (_) {}
        cleanAuthParamsFromUrl();
        lockDashboard('denied', {
          title: 'Faculty Account Inactive',
          email,
          message: 'Your instructor access has been deactivated. Please contact your department administrator, or open the Student Portal if you are a student.'
        });
        return { allowed: false, reason: 'inactive_faculty' };
      }

      // Active allowlisted instructor verified!
      writeOfflineFacultyGrant(user);
      cleanAuthParamsFromUrl();
      unlockDashboard();
      return { allowed: true, user, allowRow };
    } catch (err) {
      console.warn('[FacultyGate] Verification failed:', err);
      if (background) {
        // Don't kick an already-verified offline instructor on a transient blip
        return { allowed: _gateUnlocked, reason: 'transient_error' };
      }
      lockDashboard('offline');
      return { allowed: false, reason: 'error', error: err };
    }
  }

  function ensureAccess(onAuthorized) {
    _bootCallback = typeof onAuthorized === 'function' ? onAuthorized : null;
    bindGateEvents();

    if (!isGateEnabled()) {
      unlockDashboard();
      return Promise.resolve({ allowed: true, bypassed: true });
    }

    return verifyFacultySession();
  }

  function onFacultySignedOut() {
    clearOfflineFacultyGrant();
    if (!isGateEnabled()) return;
    lockDashboard('signin', {
      alertTone: 'info',
      alertMessage: 'You have been signed out. Sign in with an authorized faculty account to reopen the Instructor Dashboard.'
    });
  }

  window.FacultyGate = {
    isGateEnabled,
    isUnlocked: () => _gateUnlocked,
    ensureAccess,
    verifyFacultySession,
    onFacultySignedOut,
    clearOfflineFacultyGrant
  };
})();

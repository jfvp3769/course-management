/* ===========================================================================
 * SUPABASE CLIENT CONFIGURATION (SHARED BY FACULTY & STUDENT PORTALS)
 * ---------------------------------------------------------------------------
 * Uses the public publishable key only (protected by Postgres RLS).
 * Loads the self-hosted supabase.min.js bundle on demand so index.html
 * remains 100% offline-first with zero third-party CDN script execution.
 * ======================================================================== */

const PORTAL_SUPABASE_URL = 'https://uftueuzaspbwmlniokfc.supabase.co';
const PORTAL_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_5lbQYOu-hhc_FrREIvHSXw_I24-Xm0F';
const PORTAL_SUPABASE_LOCAL_SDK = 'supabase.min.js';
// Update this URL after deploying student.html to its dedicated origin (e.g. Cloudflare Pages / Netlify).
const DEFAULT_STUDENT_PORTAL_URL = 'https://jfvp3769.github.io/course-management/student.html';
const ALLOWED_STUDENT_EMAIL_DOMAIN = 'msugensan.edu.ph';
const ALLOWED_STUDENT_EMAIL_REGEX = /^[^\s@]+@msugensan\.edu\.ph$/i;

function isAllowedInstitutionalEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  return ALLOWED_STUDENT_EMAIL_REGEX.test(normalized);
}

const _portalSupabaseClients = { local: null, session: null };
let _portalSupabaseLoadPromise = null;

function getStudentPortalUrl() {
  try {
    if (typeof window !== 'undefined' && window.STUDENT_PORTAL_URL_OVERRIDE) {
      return String(window.STUDENT_PORTAL_URL_OVERRIDE);
    }
    if (typeof window !== 'undefined' && window.location && /^https?:$/i.test(window.location.protocol)) {
      const base = window.location.href.replace(/[^/]*([?#].*)?$/, '');
      return base + 'student.html';
    }
  } catch (_) {}
  return DEFAULT_STUDENT_PORTAL_URL;
}

function loadSupabaseSdk() {
  if (typeof window !== 'undefined' && window.supabase && typeof window.supabase.createClient === 'function') {
    return Promise.resolve(window.supabase);
  }
  if (_portalSupabaseLoadPromise) return _portalSupabaseLoadPromise;

  _portalSupabaseLoadPromise = new Promise((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new Error('Supabase SDK requires a browser environment.'));
      return;
    }
    const script = document.createElement('script');
    script.src = PORTAL_SUPABASE_LOCAL_SDK;
    script.async = true;
    script.onload = () => {
      if (window.supabase && typeof window.supabase.createClient === 'function') {
        resolve(window.supabase);
      } else {
        _portalSupabaseLoadPromise = null;
        reject(new Error('Supabase SDK loaded but window.supabase.createClient is unavailable.'));
      }
    };
    script.onerror = () => {
      _portalSupabaseLoadPromise = null;
      reject(new Error('Could not load local Supabase SDK (supabase.min.js).'));
    };
    document.head.appendChild(script);
  });

  return _portalSupabaseLoadPromise;
}

/**
 * Returns a Supabase client.
 * Pass `{ sessionOnly: true }` on the instructor portal so faculty JWTs are
 * scoped to `sessionStorage` and cleared automatically when the tab closes.
 */
async function getPortalSupabaseClient(options = {}) {
  const useSession = Boolean(options && options.sessionOnly);
  const slot = useSession ? 'session' : 'local';
  if (_portalSupabaseClients[slot]) return _portalSupabaseClients[slot];

  const sdk = await loadSupabaseSdk();
  const authOptions = {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: 'pkce'
  };

  if (useSession && typeof window !== 'undefined' && window.sessionStorage) {
    authOptions.storage = window.sessionStorage;
  }

  _portalSupabaseClients[slot] = sdk.createClient(
    PORTAL_SUPABASE_URL,
    PORTAL_SUPABASE_PUBLISHABLE_KEY,
    { auth: authOptions }
  );
  return _portalSupabaseClients[slot];
}

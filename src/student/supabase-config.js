/* ===========================================================================
 * SUPABASE CLIENT CONFIGURATION (SHARED BY FACULTY & STUDENT PORTALS)
 * ---------------------------------------------------------------------------
 * Uses the public publishable key only (protected by Postgres RLS).
 * Dynamically loads @supabase/supabase-js on demand so index.html remains
 * 100% offline-first with zero blocking network requests on startup.
 * ======================================================================== */

const PORTAL_SUPABASE_URL = 'https://uftueuzaspbwmlniokfc.supabase.co';
const PORTAL_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_5lbQYOu-hhc_FrREIvHSXw_I24-Xm0F';
const PORTAL_SUPABASE_CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/dist/umd/supabase.min.js';
const DEFAULT_STUDENT_PORTAL_URL = 'https://jfvp3769.github.io/course-management/student.html';
const DEFAULT_INSTRUCTOR_EMAIL = 'johnfrancis.pedroso@msugensan.edu.ph';
const ALLOWED_STUDENT_EMAIL_DOMAIN = 'msugensan.edu.ph';
const ALLOWED_STUDENT_EMAIL_REGEX = /^[^\s@]+@msugensan\.edu\.ph$/i;

function isAllowedInstitutionalEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  return ALLOWED_STUDENT_EMAIL_REGEX.test(normalized);
}

let _portalSupabaseClient = null;
let _portalSupabaseLoadPromise = null;

function getStudentPortalUrl() {
  try {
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
    script.src = PORTAL_SUPABASE_CDN;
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
      reject(new Error('Could not load Supabase SDK. Please check your internet connection.'));
    };
    document.head.appendChild(script);
  });

  return _portalSupabaseLoadPromise;
}

async function getPortalSupabaseClient() {
  if (_portalSupabaseClient) return _portalSupabaseClient;
  const sdk = await loadSupabaseSdk();
  _portalSupabaseClient = sdk.createClient(PORTAL_SUPABASE_URL, PORTAL_SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true
    }
  });
  return _portalSupabaseClient;
}

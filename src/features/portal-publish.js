/* ===========================================================================
 * STUDENT PORTAL PUBLISHER (MULTI-INSTRUCTOR, OFFLINE-FIRST FACULTY SYNC)
 * ---------------------------------------------------------------------------
 * Computes section & subject-wide rankings/percentiles and anonymized class
 * benchmarks using the exact Gradebook engine, enforces privacy settings
 * BEFORE upload, and publishes atomically via Postgres RPC (RLS-protected).
 * Private faculty notes are NEVER sent. Uses Google Workspace SSO only.
 * ======================================================================== */

const PORTAL_PRIVACY_STORAGE_KEY = 'FACULTY_PORTAL_PRIVACY_PREFS_V1';

const DEFAULT_PORTAL_PRIVACY = {
  showPercentile: true,
  showExactRank: true,
  showClassAvg: true,
  minCohortSize: 5
};

let _portalPublishState = {
  user: null,
  isAllowlisted: false,
  isAdmin: false,
  facultyDisplayName: '',
  facultyAccountsList: [],
  showAdminPanel: false,
  adminStatusMsg: '',
  adminStatusTone: 'info',
  publishedSectionsMap: {}, // section_key -> { id, published_at }
  isPublishing: false,
  selectedSections: new Set(),
  lastPublishResult: null
};

function getPortalPrivacyPrefs() {
  try {
    const raw = localStorage.getItem(PORTAL_PRIVACY_STORAGE_KEY);
    if (raw) return Object.assign({}, DEFAULT_PORTAL_PRIVACY, JSON.parse(raw));
  } catch (_) {}
  return Object.assign({}, DEFAULT_PORTAL_PRIVACY);
}

function savePortalPrivacyPrefs(prefs) {
  try {
    localStorage.setItem(PORTAL_PRIVACY_STORAGE_KEY, JSON.stringify(prefs));
  } catch (_) {}
}

function isStudentExcludedFromRanking(student) {
  if (!student) return true;
  const ov = String(student.statusOverride || '').toUpperCase();
  return ov === 'DRP' || ov === 'WDRW';
}

function normalizeActivityNameKey(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function computeQuantile(sortedAsc, q) {
  if (!sortedAsc.length) return 0;
  if (sortedAsc.length === 1) return Math.round(sortedAsc[0] * 100) / 100;
  const pos = (sortedAsc.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sortedAsc[base + 1] !== undefined ? sortedAsc[base + 1] : sortedAsc[base];
  return Math.round((sortedAsc[base] + rest * (next - sortedAsc[base])) * 100) / 100;
}

function computeCohortStats(values) {
  const nums = (values || []).map(v => Number(v)).filter(v => Number.isFinite(v));
  const n = nums.length;
  if (n === 0) {
    return { count: 0, mean: 0, median: 0, stdDev: 0, min: 0, max: 0, p25: 0, p75: 0, p90: 0 };
  }
  const sortedAsc = [...nums].sort((a, b) => a - b);
  const sum = nums.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  const variance = nums.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / n;
  return {
    count: n,
    mean: Math.round(mean * 100) / 100,
    median: computeQuantile(sortedAsc, 0.5),
    stdDev: Math.round(Math.sqrt(variance) * 100) / 100,
    min: Math.round(sortedAsc[0] * 100) / 100,
    max: Math.round(sortedAsc[n - 1] * 100) / 100,
    p25: computeQuantile(sortedAsc, 0.25),
    p75: computeQuantile(sortedAsc, 0.75),
    p90: computeQuantile(sortedAsc, 0.90)
  };
}

/**
 * Standard competition rank + mid-rank percentile (fair tie handling).
 * Returns null if cohort is empty or value is not finite.
 */
function computeScoreRanking(value, cohortValues) {
  const num = Number(value);
  const nums = (cohortValues || []).map(v => Number(v)).filter(v => Number.isFinite(v));
  const n = nums.length;
  if (!Number.isFinite(num) || n === 0) return null;

  const EPS = 1e-6;
  let greater = 0;
  let less = 0;
  let equal = 0;
  for (let i = 0; i < n; i++) {
    const v = nums[i];
    if (v > num + EPS) greater++;
    else if (v < num - EPS) less++;
    else equal++;
  }

  const rank = greater + 1;
  // Mid-rank percentile: fraction of cohort at or below this score (ties split evenly)
  const percentile = Math.round(((less + 0.5 * equal) / n) * 1000) / 10;
  const topPct = Math.max(1, Math.min(100, Math.round((rank / n) * 100)));

  return {
    rank,
    total: n,
    percentile,
    topPct
  };
}

function getAllAvailableSectionKeys() {
  const keys = [];
  if (typeof courseData !== 'undefined' && courseData && Array.isArray(courseData.subjects)) {
    courseData.subjects.forEach(sub => {
      (sub.sections || []).forEach(sec => {
        keys.push(`${sub.code} - ${sec}`);
      });
    });
  }
  return keys;
}

/**
 * Pure builder for section + student payloads.
 * Computes exact grades, anonymized section & subject-wide benchmarks,
 * and per-activity / per-category / overall rankings for every student.
 * Strictly strips disabled stats/ranks BEFORE upload so students cannot
 * bypass privacy toggles via DevTools or direct Supabase API queries.
 */
function buildPortalPublishPayloads(selectedSectionKeys, privacySettings) {
  const rawPrivacy = Object.assign({}, DEFAULT_PORTAL_PRIVACY, privacySettings || {});
  const privacy = {
    showPercentile: Boolean(rawPrivacy.showPercentile),
    showExactRank: Boolean(rawPrivacy.showExactRank),
    showClassAvg: Boolean(rawPrivacy.showClassAvg),
    minCohortSize: Math.max(1, parseInt(rawPrivacy.minCohortSize, 10) || 5)
  };
  const instructorEmail = String(rawPrivacy.instructorEmail || (semesterConfig && semesterConfig.facultyEmail) || '').trim().toLowerCase();
  const instructorName = String(rawPrivacy.instructorName || _portalPublishState.facultyDisplayName || '').trim();

  const roster = Array.isArray(studentRoster) ? studentRoster : [];
  const subjects = (courseData && Array.isArray(courseData.subjects)) ? courseData.subjects : [];
  const selectedSet = new Set(selectedSectionKeys || []);

  const subjectByCode = new Map();
  subjects.forEach(s => subjectByCode.set(s.code, s));

  // Pre-evaluate every student across ALL sections so subject-wide cohorts include sibling sections
  const evaluatedBySection = new Map();
  const evaluatedBySubject = new Map();

  const allSectionKeys = getAllAvailableSectionKeys();
  allSectionKeys.forEach(secKey => {
    const courseCode = secKey.includes(' - ') ? secKey.split(' - ')[0].trim() : secKey.trim();
    const config = getGradingConfig(secKey);
    const secStudents = roster.filter(s => s && s.section === secKey);
    const evals = secStudents.map(student => {
      const gradeRes = calculateStudentGrade(student, config, secKey);
      const subScores = {};
      const subPcts = {};
      const subPctsByName = {};
      (config.categories || []).forEach(cat => {
        (cat.subActivities || []).forEach(sub => {
          const maxScore = (sub.maxScore && sub.maxScore > 0) ? sub.maxScore : 100;
          const rawScore = getStudentScore(student, sub.id, cat.id, maxScore);
          const pct = maxScore > 0 ? Math.round((rawScore / maxScore) * 10000) / 100 : 0;
          subScores[sub.id] = rawScore;
          subPcts[sub.id] = pct;
          subPctsByName[normalizeActivityNameKey(sub.name)] = pct;
        });
      });

      return {
        student,
        sectionKey: secKey,
        courseCode,
        config,
        gradeRes,
        weightedTotal: Math.round((parseFloat(gradeRes.total) || 0) * 100) / 100,
        categoryTotals: gradeRes.categoryTotals || {},
        subScores,
        subPcts,
        subPctsByName,
        excluded: isStudentExcludedFromRanking(student)
      };
    });

    evaluatedBySection.set(secKey, evals);
    if (!evaluatedBySubject.has(courseCode)) evaluatedBySubject.set(courseCode, []);
    evaluatedBySubject.get(courseCode).push(...evals);
  });

  const sectionsOut = [];
  const recordsBySection = {};
  const warnings = [];

  const allowPercentile = privacy.showPercentile;
  const allowExactRank = allowPercentile && privacy.showExactRank;
  const sanitizeRankObj = (r) => {
    if (!r || !allowPercentile) return null;
    if (!allowExactRank) {
      return { percentile: r.percentile, topPct: r.topPct };
    }
    return r;
  };

  selectedSet.forEach(secKey => {
    const evals = evaluatedBySection.get(secKey) || [];
    const courseCode = secKey.includes(' - ') ? secKey.split(' - ')[0].trim() : secKey.trim();
    const sectionName = secKey.includes(' - ') ? secKey.split(' - ').slice(1).join(' - ').trim() : secKey.trim();
    const subMeta = subjectByCode.get(courseCode) || { code: courseCode, title: courseCode, colorTheme: 'blue', sections: [sectionName] };
    const config = getGradingConfig(secKey);
    const scaleInfo = getActiveGradingScale(secKey);

    const activeSectionEvals = evals.filter(ev => !ev.excluded);
    const siblingSections = (subMeta.sections || []).map(s => `${subMeta.code} - ${s}`);
    const hasMultiSectionSubject = siblingSections.length > 1;
    const activeSubjectEvals = hasMultiSectionSubject
      ? (evaluatedBySubject.get(courseCode) || []).filter(ev => !ev.excluded)
      : [];

    // Check missing, non-institutional, or duplicate emails
    const isAllowedEmail = (em) => (typeof isAllowedInstitutionalEmail === 'function')
      ? isAllowedInstitutionalEmail(em)
      : /^[^\s@]+@msugensan\.edu\.ph$/i.test(String(em || '').trim().toLowerCase());

    const seenEmails = new Set();
    let missingEmailCount = 0;
    let nonInstitutionalEmailCount = 0;
    let duplicateEmailCount = 0;
    evals.forEach(ev => {
      const email = String(ev.student.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) {
        missingEmailCount++;
      } else if (!isAllowedEmail(email)) {
        nonInstitutionalEmailCount++;
      } else if (seenEmails.has(email)) {
        duplicateEmailCount++;
      } else {
        seenEmails.add(email);
      }
    });
    if (missingEmailCount > 0) {
      warnings.push(`${secKey}: ${missingEmailCount} student(s) have no valid email and won't be able to sign in.`);
    }
    if (nonInstitutionalEmailCount > 0) {
      warnings.push(`${secKey}: ${nonInstitutionalEmailCount} student(s) do not use an @msugensan.edu.ph email and were skipped.`);
    }
    if (duplicateEmailCount > 0) {
      warnings.push(`${secKey}: ${duplicateEmailCount} duplicate student email(s) detected.`);
    }

    const minCohort = privacy.minCohortSize;
    const canPublishSectionStats = privacy.showClassAvg && activeSectionEvals.length >= minCohort;
    const canPublishSubjectStats = privacy.showClassAvg && hasMultiSectionSubject && activeSubjectEvals.length >= minCohort;

    // Section-level cohort arrays
    const secTotals = activeSectionEvals.map(ev => ev.weightedTotal);
    const subTotals = activeSubjectEvals.map(ev => ev.weightedTotal);

    const secCategoryArrays = {};
    const subCategoryArrays = {};
    const secActivityArrays = {};
    const subActivityPctArrays = {};

    (config.categories || []).forEach(cat => {
      secCategoryArrays[cat.id] = activeSectionEvals.map(ev => Number(ev.categoryTotals[cat.id]) || 0);
      if (hasMultiSectionSubject) {
        const catNameNorm = normalizeActivityNameKey(cat.name);
        subCategoryArrays[cat.id] = activeSubjectEvals
          .map(ev => {
            if (ev.categoryTotals[cat.id] !== undefined) return Number(ev.categoryTotals[cat.id]);
            const matchedCat = (ev.config.categories || []).find(c => normalizeActivityNameKey(c.name) === catNameNorm);
            return matchedCat && ev.categoryTotals[matchedCat.id] !== undefined ? Number(ev.categoryTotals[matchedCat.id]) : null;
          })
          .filter(v => v !== null && Number.isFinite(v));
      }

      (cat.subActivities || []).forEach(sub => {
        secActivityArrays[sub.id] = activeSectionEvals.map(ev => ev.subScores[sub.id]);
        if (hasMultiSectionSubject) {
          const nameKey = normalizeActivityNameKey(sub.name);
          subActivityPctArrays[sub.id] = activeSubjectEvals
            .map(ev => {
              if (ev.subPcts[sub.id] !== undefined) return ev.subPcts[sub.id];
              if (ev.subPctsByName[nameKey] !== undefined) return ev.subPctsByName[nameKey];
              return null;
            })
            .filter(v => v !== null && Number.isFinite(v));
        }
      });
    });

    // Only compute and upload aggregate stats when showClassAvg is enabled AND cohort meets minCohortSize
    let sectionStats = {};
    let subjectStats = null;

    if (canPublishSectionStats) {
      const gradeBuckets = { superior: 0, veryGood: 0, passing: 0, incomplete: 0, failed: 0 };
      activeSectionEvals.forEach(ev => {
        const g = ev.gradeRes.msu ? ev.gradeRes.msu.grade : '5.00';
        const n = parseFloat(g);
        if (g === 'INC') gradeBuckets.incomplete++;
        else if (g === '5.00' || (!isNaN(n) && n > 3.0)) gradeBuckets.failed++;
        else if (!isNaN(n) && n <= 1.50) gradeBuckets.superior++;
        else if (!isNaN(n) && n <= 2.25) gradeBuckets.veryGood++;
        else gradeBuckets.passing++;
      });

      const sectionCategoryStats = {};
      const sectionActivityStats = {};
      (config.categories || []).forEach(cat => {
        sectionCategoryStats[cat.id] = computeCohortStats(secCategoryArrays[cat.id]);
        (cat.subActivities || []).forEach(sub => {
          const maxScore = (sub.maxScore && sub.maxScore > 0) ? sub.maxScore : 100;
          const rawStats = computeCohortStats(secActivityArrays[sub.id]);
          sectionActivityStats[sub.id] = Object.assign({}, rawStats, {
            maxScore,
            meanPct: maxScore > 0 ? Math.round((rawStats.mean / maxScore) * 1000) / 10 : 0,
            medianPct: maxScore > 0 ? Math.round((rawStats.median / maxScore) * 1000) / 10 : 0
          });
        });
      });

      sectionStats = {
        overall: computeCohortStats(secTotals),
        gradeBuckets,
        categories: sectionCategoryStats,
        activities: sectionActivityStats
      };
    }

    if (canPublishSubjectStats) {
      const subjectCategoryStats = {};
      const subjectActivityStats = {};
      (config.categories || []).forEach(cat => {
        if (subCategoryArrays[cat.id] && subCategoryArrays[cat.id].length >= minCohort) {
          subjectCategoryStats[cat.id] = computeCohortStats(subCategoryArrays[cat.id]);
        }
        (cat.subActivities || []).forEach(sub => {
          if (subActivityPctArrays[sub.id] && subActivityPctArrays[sub.id].length >= minCohort) {
            subjectActivityStats[sub.id] = computeCohortStats(subActivityPctArrays[sub.id]);
          }
        });
      });

      subjectStats = {
        sectionCount: siblingSections.length,
        overall: computeCohortStats(subTotals),
        categories: subjectCategoryStats,
        activities: subjectActivityStats
      };
    }

    const safeLogo = (semesterConfig && semesterConfig.schoolLogo && typeof sanitizeImageDataUrl === 'function')
      ? sanitizeImageDataUrl(semesterConfig.schoolLogo)
      : ((semesterConfig && semesterConfig.schoolLogo) || '');

    sectionsOut.push({
      semester_key: (semesterConfig && semesterConfig.title) || 'Current Semester',
      school_name: (semesterConfig && semesterConfig.schoolName) || 'University Faculty Portal',
      school_logo: safeLogo,
      instructor_name: instructorName,
      instructor_email: isAllowedEmail(instructorEmail) ? instructorEmail : '',
      course_code: courseCode,
      course_title: subMeta.title || courseCode,
      section_name: sectionName,
      section_key: secKey,
      color_theme: subMeta.colorTheme || 'blue',
      grading_config: config,
      grading_scale: scaleInfo.scale,
      privacy_settings: privacy,
      section_stats: sectionStats,
      subject_stats: subjectStats
    });

    // Build individual student rows (ONLY own scores + privacy-filtered rankings)
    const studentRows = [];

    evals.forEach(ev => {
      const email = String(ev.student.email || '').trim().toLowerCase();
      if (!isAllowedEmail(email)) return;

      const canRankSection = allowPercentile && !ev.excluded && activeSectionEvals.length >= minCohort;
      const canRankSubject = allowPercentile && !ev.excluded && hasMultiSectionSubject && activeSubjectEvals.length >= minCohort;

      const secOverallRank = canRankSection ? computeScoreRanking(ev.weightedTotal, secTotals) : null;
      const subOverallRank = canRankSubject ? computeScoreRanking(ev.weightedTotal, subTotals) : null;

      const activityRankings = { categories: {}, activities: {} };
      (config.categories || []).forEach(cat => {
        const catVal = Number(ev.categoryTotals[cat.id]) || 0;
        activityRankings.categories[cat.id] = {
          pct: Math.round(catVal * 100) / 100,
          section: canRankSection ? sanitizeRankObj(computeScoreRanking(catVal, secCategoryArrays[cat.id])) : null,
          subject: (canRankSubject && subCategoryArrays[cat.id] && subCategoryArrays[cat.id].length >= minCohort)
            ? sanitizeRankObj(computeScoreRanking(catVal, subCategoryArrays[cat.id]))
            : null
        };

        (cat.subActivities || []).forEach(sub => {
          const maxScore = (sub.maxScore && sub.maxScore > 0) ? sub.maxScore : 100;
          const rawScore = ev.subScores[sub.id];
          const pct = ev.subPcts[sub.id];
          const subArr = subActivityPctArrays[sub.id];
          activityRankings.activities[sub.id] = {
            score: rawScore,
            maxScore,
            pct,
            section: canRankSection ? sanitizeRankObj(computeScoreRanking(rawScore, secActivityArrays[sub.id])) : null,
            subject: (canRankSubject && subArr && subArr.length >= minCohort)
              ? sanitizeRankObj(computeScoreRanking(pct, subArr))
              : null
          };
        });
      });

      studentRows.push({
        student_id_number: String(ev.student.id || '').trim(),
        student_email: email,
        first_name: String(ev.student.first || '').trim(),
        last_name: String(ev.student.last || '').trim(),
        status_override: ev.student.statusOverride || null,
        scores: ev.subScores,
        category_totals: ev.categoryTotals,
        weighted_total: ev.weightedTotal,
        official_grade: ev.gradeRes.msu ? ev.gradeRes.msu.grade : '5.00',
        grade_status: ev.gradeRes.msu ? (ev.gradeRes.msu.status || 'Active') : 'Active',
        section_rank: allowExactRank && secOverallRank ? secOverallRank.rank : null,
        section_total: allowExactRank && secOverallRank ? secOverallRank.total : null,
        section_percentile: allowPercentile && secOverallRank ? secOverallRank.percentile : null,
        subject_rank: allowExactRank && subOverallRank ? subOverallRank.rank : null,
        subject_total: allowExactRank && subOverallRank ? subOverallRank.total : null,
        subject_percentile: allowPercentile && subOverallRank ? subOverallRank.percentile : null,
        activity_rankings: activityRankings
      });
    });

    recordsBySection[secKey] = studentRows;
  });

  return {
    sections: sectionsOut,
    recordsBySection,
    warnings
  };
}

// ===========================================================================
// FACULTY PUBLISH MODAL UI, GOOGLE SSO, & ADMIN ALLOWLIST MANAGEMENT
// ===========================================================================

async function refreshPortalAuthAndStatus() {
  try {
    const sb = await getPortalSupabaseClient({ scope: 'faculty' });
    const { data: { session } } = await sb.auth.getSession();
    _portalPublishState.user = session ? session.user : null;
    _portalPublishState.isAllowlisted = false;
    _portalPublishState.isAdmin = false;
    _portalPublishState.facultyDisplayName = '';
    _portalPublishState.facultyAccountsList = [];
    _portalPublishState.publishedSectionsMap = {};

    if (_portalPublishState.user && _portalPublishState.user.email) {
      const userEmail = _portalPublishState.user.email.toLowerCase();

      // Reject non-institutional Google accounts immediately
      if (typeof isAllowedInstitutionalEmail === 'function' && !isAllowedInstitutionalEmail(userEmail)) {
        await sb.auth.signOut();
        _portalPublishState.user = null;
        showToast('Only @msugensan.edu.ph Google accounts can sign in to publish.', '⚠️');
        renderStudentPortalPublishModal();
        return;
      }

      const { data: allowRow } = await sb
        .from('faculty_accounts')
        .select('email, display_name, role, is_active')
        .eq('email', userEmail)
        .maybeSingle();

      _portalPublishState.isAllowlisted = Boolean(allowRow && allowRow.is_active !== false);
      _portalPublishState.isAdmin = Boolean(allowRow && allowRow.role === 'admin' && allowRow.is_active !== false);
      _portalPublishState.facultyDisplayName =
        (allowRow && allowRow.display_name) ||
        (_portalPublishState.user.user_metadata && (_portalPublishState.user.user_metadata.full_name || _portalPublishState.user.user_metadata.name)) ||
        '';

      if (_portalPublishState.isAllowlisted) {
        const semKey = (semesterConfig && semesterConfig.title) || 'Current Semester';
        const { data: existing } = await sb
          .from('published_sections')
          .select('id, section_key, published_at')
          .eq('semester_key', semKey);

        (existing || []).forEach(row => {
          _portalPublishState.publishedSectionsMap[row.section_key] = row;
        });

        if (_portalPublishState.isAdmin) {
          const { data: allFac } = await sb
            .from('faculty_accounts')
            .select('email, display_name, role, is_active, created_at')
            .order('created_at', { ascending: true });
          _portalPublishState.facultyAccountsList = allFac || [];
        }
      }
    }
  } catch (err) {
    console.warn('[PortalPublish] Could not check Supabase session:', err);
  }
  renderStudentPortalPublishModal();
  if (window.CloudSync && typeof window.CloudSync.onAuthRefreshed === 'function') {
    window.CloudSync.onAuthRefreshed(_portalPublishState);
  }
  if (typeof refreshStudentPortalViews === 'function') {
    refreshStudentPortalViews(true);
  }
}

function openStudentPortalPublishModal() {
  const modal = document.getElementById('student-portal-publish-modal');
  if (!modal) return;

  const allKeys = getAllAvailableSectionKeys();
  if (_portalPublishState.selectedSections.size === 0) {
    allKeys.forEach(k => _portalPublishState.selectedSections.add(k));
  }
  _portalPublishState.lastPublishResult = null;
  _portalPublishState.adminStatusMsg = '';
  modal.classList.remove('hidden');
  renderStudentPortalPublishModal();
  refreshPortalAuthAndStatus();
}

function closeStudentPortalPublishModal() {
  const modal = document.getElementById('student-portal-publish-modal');
  if (modal) modal.classList.add('hidden');
}

function togglePortalSectionSelection(e, target, data) {
  const key = data && data.sectionKey ? data.sectionKey : (target ? target.value : '');
  if (!key) return;
  if (_portalPublishState.selectedSections.has(key)) {
    _portalPublishState.selectedSections.delete(key);
  } else {
    _portalPublishState.selectedSections.add(key);
  }
  renderStudentPortalPublishModal();
}

function selectAllPortalSections(e, target, data) {
  const mode = data && data.mode ? data.mode : 'all';
  _portalPublishState.selectedSections.clear();
  if (mode === 'all') {
    getAllAvailableSectionKeys().forEach(k => _portalPublishState.selectedSections.add(k));
  }
  renderStudentPortalPublishModal();
}

function onPortalPrivacyPrefChange() {
  const prefs = {
    showPercentile: Boolean(document.getElementById('portal-pref-percentile')?.checked),
    showExactRank: Boolean(document.getElementById('portal-pref-exact-rank')?.checked),
    showClassAvg: Boolean(document.getElementById('portal-pref-class-avg')?.checked),
    minCohortSize: Math.max(1, parseInt(document.getElementById('portal-pref-min-cohort')?.value, 10) || 5)
  };
  savePortalPrivacyPrefs(prefs);
}

function copyStudentPortalLink() {
  const url = getStudentPortalUrl();
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(() => {
      showToast('Student Portal link copied to clipboard!');
    }).catch(() => {
      showToast(`Student Portal URL: ${url}`);
    });
  } else {
    showToast(`Student Portal URL: ${url}`);
  }
}

async function facultyPortalSignInGoogle() {
  if (typeof window !== 'undefined' && window.location && window.location.protocol === 'file:') {
    showToast('Google Sign-In requires the hosted https:// link (not file://).', '⚠️');
    return;
  }
  try {
    const sb = await getPortalSupabaseClient({ scope: 'faculty' });
    const allowedDomain = (typeof ALLOWED_STUDENT_EMAIL_DOMAIN === 'string')
      ? ALLOWED_STUDENT_EMAIL_DOMAIN
      : 'msugensan.edu.ph';
    const { error } = await sb.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.href.split('#')[0].split('?')[0],
        queryParams: {
          hd: allowedDomain,
          prompt: 'select_account'
        }
      }
    });
    if (error) throw error;
  } catch (err) {
    console.error('[PortalPublish] Google sign-in failed:', err);
    showToast(err.message || 'Google Sign-In failed.', '⚠️');
  }
}

async function facultyPortalSignOut() {
  try {
    const sb = await getPortalSupabaseClient({ scope: 'faculty' });
    await sb.auth.signOut();
    _portalPublishState.user = null;
    _portalPublishState.isAllowlisted = false;
    _portalPublishState.isAdmin = false;
    _portalPublishState.facultyDisplayName = '';
    _portalPublishState.facultyAccountsList = [];
    _portalPublishState.publishedSectionsMap = {};
    showToast('Signed out of Instructor Account.');
    renderStudentPortalPublishModal();
    if (window.CloudSync && typeof window.CloudSync.onSignedOut === 'function') {
      window.CloudSync.onSignedOut();
    }
    if (typeof refreshStudentPortalViews === 'function') {
      refreshStudentPortalViews(true);
    }
    if (window.FacultyGate && typeof window.FacultyGate.onFacultySignedOut === 'function') {
      window.FacultyGate.onFacultySignedOut();
    }
  } catch (err) {
    console.error('[PortalPublish] Sign out failed:', err);
  }
}

function toggleAdminFacultyPanel() {
  if (!_portalPublishState.isAdmin) return;
  _portalPublishState.showAdminPanel = !_portalPublishState.showAdminPanel;
  _portalPublishState.adminStatusMsg = '';
  renderStudentPortalPublishModal();
}

async function adminAddFacultyAccount() {
  if (!_portalPublishState.isAdmin) return;
  const emailEl = document.getElementById('admin-new-faculty-email');
  const nameEl = document.getElementById('admin-new-faculty-name');
  const email = (emailEl ? emailEl.value : '').trim().toLowerCase();
  const displayName = (nameEl ? nameEl.value : '').trim();

  if (!isAllowedInstitutionalEmail(email)) {
    _portalPublishState.adminStatusMsg = 'Please enter a valid @msugensan.edu.ph institutional email.';
    _portalPublishState.adminStatusTone = 'error';
    renderStudentPortalPublishModal();
    return;
  }

  try {
    const sb = await getPortalSupabaseClient({ scope: 'faculty' });
    const { error } = await sb
      .from('faculty_accounts')
      .upsert(
        { email, display_name: displayName || email.split('@')[0], role: 'faculty', is_active: true },
        { onConflict: 'email' }
      );
    if (error) throw error;

    _portalPublishState.adminStatusMsg = `Added ${email} to the faculty allowlist.`;
    _portalPublishState.adminStatusTone = 'success';
    await refreshPortalAuthAndStatus();
  } catch (err) {
    console.error('[PortalPublish] Admin add faculty failed:', err);
    _portalPublishState.adminStatusMsg = err.message || 'Could not add faculty account.';
    _portalPublishState.adminStatusTone = 'error';
    renderStudentPortalPublishModal();
  }
}

async function adminToggleFacultyActive(e, target, data) {
  if (!_portalPublishState.isAdmin) return;
  const targetEmail = String((data && data.email) || '').trim().toLowerCase();
  const nextActive = String((data && data.nextActive) || '') === 'true';
  const myEmail = (_portalPublishState.user && _portalPublishState.user.email)
    ? _portalPublishState.user.email.toLowerCase()
    : '';

  if (!targetEmail || targetEmail === myEmail) {
    showToast('You cannot deactivate your own admin account.', '⚠️');
    return;
  }

  try {
    const sb = await getPortalSupabaseClient({ scope: 'faculty' });
    const { error } = await sb
      .from('faculty_accounts')
      .update({ is_active: nextActive })
      .eq('email', targetEmail);
    if (error) throw error;

    _portalPublishState.adminStatusMsg = `${targetEmail} ${nextActive ? 'reactivated' : 'deactivated'}.`;
    _portalPublishState.adminStatusTone = 'success';
    await refreshPortalAuthAndStatus();
  } catch (err) {
    console.error('[PortalPublish] Admin toggle faculty failed:', err);
    _portalPublishState.adminStatusMsg = err.message || 'Could not update faculty status.';
    _portalPublishState.adminStatusTone = 'error';
    renderStudentPortalPublishModal();
  }
}

async function publishSelectedSectionsToPortal() {
  if (_portalPublishState.isPublishing) return;
  if (!_portalPublishState.user || !_portalPublishState.isAllowlisted) {
    showToast('Please sign in with your allowlisted @msugensan.edu.ph Google account first.', '⚠️');
    return;
  }

  const selectedKeys = [..._portalPublishState.selectedSections];
  if (selectedKeys.length === 0) {
    showToast('Select at least one section to publish.', '⚠️');
    return;
  }

  _portalPublishState.isPublishing = true;
  renderStudentPortalPublishModal();

  try {
    const sb = await getPortalSupabaseClient({ scope: 'faculty' });
    const signedInEmail = _portalPublishState.user.email.toLowerCase();
    const prefs = Object.assign({}, getPortalPrivacyPrefs(), {
      instructorEmail: signedInEmail,
      instructorName: _portalPublishState.facultyDisplayName || signedInEmail.split('@')[0]
    });
    const payload = buildPortalPublishPayloads(selectedKeys, prefs);
    const nowIso = new Date().toISOString();

    let publishedSectionCount = 0;
    let publishedStudentCount = 0;

    for (const sec of payload.sections) {
      const studentRows = payload.recordsBySection[sec.section_key] || [];

      // Atomic transactional publish via Postgres RPC (RLS-enforced via SECURITY INVOKER)
      const { data: rpcResult, error: rpcErr } = await sb.rpc('publish_section_snapshot', {
        p_section: sec,
        p_students: studentRows
      });
      if (rpcErr) throw rpcErr;

      _portalPublishState.publishedSectionsMap[sec.section_key] = {
        id: rpcResult.id,
        section_key: rpcResult.section_key || sec.section_key,
        published_at: rpcResult.published_at || nowIso
      };
      publishedSectionCount++;
      publishedStudentCount += Number(rpcResult.student_count ?? studentRows.length);
    }

    _portalPublishState.lastPublishResult = {
      sections: publishedSectionCount,
      students: publishedStudentCount,
      warnings: payload.warnings,
      at: nowIso
    };
    showToast(`Published ${publishedStudentCount} student records across ${publishedSectionCount} section(s)!`);
    if (typeof refreshStudentPortalViews === 'function') {
      refreshStudentPortalViews(true);
    }
  } catch (err) {
    console.error('[PortalPublish] Publish failed:', err);
    showToast(err.message || 'Failed to publish grades.', '⚠️');
  } finally {
    _portalPublishState.isPublishing = false;
    renderStudentPortalPublishModal();
  }
}

async function unpublishPortalSection(e, target, data) {
  const sectionKey = data && data.sectionKey ? data.sectionKey : '';
  const existing = _portalPublishState.publishedSectionsMap[sectionKey];
  if (!existing || !existing.id) return;

  try {
    const sb = await getPortalSupabaseClient({ scope: 'faculty' });
    const { error } = await sb
      .from('published_sections')
      .delete()
      .eq('id', existing.id);
    if (error) throw error;
    delete _portalPublishState.publishedSectionsMap[sectionKey];
    showToast(`Unpublished ${sectionKey} from Student Portal.`);
    renderStudentPortalPublishModal();
    if (typeof refreshStudentPortalViews === 'function') {
      refreshStudentPortalViews(true);
    }
  } catch (err) {
    console.error('[PortalPublish] Unpublish failed:', err);
    showToast(err.message || 'Failed to unpublish section.', '⚠️');
  }
}

function renderAdminAllowlistSection() {
  if (!_portalPublishState.isAdmin) return '';
  const myEmail = (_portalPublishState.user && _portalPublishState.user.email)
    ? _portalPublishState.user.email.toLowerCase()
    : '';
  const list = _portalPublishState.facultyAccountsList || [];
  const msgClass = _portalPublishState.adminStatusTone === 'error'
    ? 'text-rose-700 dark:text-rose-300'
    : 'text-emerald-700 dark:text-emerald-300';

  return `
    <div class="rounded-xl border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/40 dark:bg-indigo-950/30 p-3 space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <div class="text-xs font-extrabold uppercase tracking-wider text-indigo-800 dark:text-indigo-200">
          Department Admin: Faculty Allowlist (${list.filter(f => f.is_active !== false).length} active)
        </div>
        <button type="button" data-action="toggleAdminFacultyPanel" class="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 hover:underline cursor-pointer">
          ${_portalPublishState.showAdminPanel ? 'Hide' : 'Manage Instructors'}
        </button>
      </div>
      ${_portalPublishState.showAdminPanel ? `
        <div class="space-y-2.5 pt-2 border-t border-indigo-200/70 dark:border-indigo-800/60">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input id="admin-new-faculty-email" type="email" placeholder="colleague@msugensan.edu.ph" class="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
            <div class="flex gap-1.5">
              <input id="admin-new-faculty-name" type="text" placeholder="Display Name (e.g. Prof. Reyes)" class="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
              <button type="button" data-action="adminAddFacultyAccount" class="px-3 py-1.5 rounded-lg text-xs font-bold app-themed-btn-primary cursor-pointer shrink-0">
                Add
              </button>
            </div>
          </div>
          ${_portalPublishState.adminStatusMsg ? `<div class="text-[11px] font-bold ${msgClass}">${escapeHtml(_portalPublishState.adminStatusMsg)}</div>` : ''}
          <div class="space-y-1 max-h-40 overflow-y-auto pr-1">
            ${list.map(fac => {
              const isSelf = fac.email === myEmail;
              const isActive = fac.is_active !== false;
              return `
                <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700/80 text-xs">
                  <div class="min-w-0">
                    <div class="font-bold text-slate-800 dark:text-slate-100 truncate">
                      ${escapeHtml(fac.display_name || fac.email)}
                      ${fac.role === 'admin' ? '<span class="ml-1 px-1.5 py-0.5 rounded text-[9px] font-extrabold uppercase bg-indigo-100 dark:bg-indigo-900 text-indigo-700 dark:text-indigo-200">Admin</span>' : ''}
                      ${!isActive ? '<span class="ml-1 px-1.5 py-0.5 rounded text-[9px] font-extrabold uppercase bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300">Inactive</span>' : ''}
                    </div>
                    <div class="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">${escapeHtml(fac.email)}</div>
                  </div>
                  ${!isSelf ? `
                    <button type="button" data-action="adminToggleFacultyActive" data-email="${escapeHtml(fac.email)}" data-next-active="${isActive ? 'false' : 'true'}" class="text-[11px] font-bold ${isActive ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'} hover:underline cursor-pointer shrink-0">
                      ${isActive ? 'Deactivate' : 'Reactivate'}
                    </button>
                  ` : '<span class="text-[10px] text-slate-400 shrink-0">You</span>'}
                </div>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}
    </div>
  `;
}

function renderTermSettingsFacultyAuth() {
  const container = document.getElementById('term-settings-faculty-auth');
  if (!container) return;

  if (_portalPublishState.user) {
    const email = _portalPublishState.user.email || '';
    const emailInput = document.getElementById('setting-faculty-email');
    if (emailInput && !emailInput.value.trim() && email) {
      emailInput.value = email;
    }

    const badgeClass = _portalPublishState.isAllowlisted
      ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
      : 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800';

    container.innerHTML = `
      <div class="p-3 rounded-xl border ${badgeClass} flex items-center justify-between gap-2.5 flex-wrap">
        <div class="min-w-0">
          <div class="text-[10px] font-extrabold uppercase tracking-wider">
            ${_portalPublishState.isAllowlisted
              ? (_portalPublishState.isAdmin ? 'Signed In • Admin Instructor' : 'Signed In • Verified Instructor')
              : 'Signed In • Pending Faculty Approval'}
          </div>
          <div class="text-xs font-mono font-bold truncate mt-0.5">${escapeHtml(email)}</div>
          <div class="text-[10px] opacity-80 mt-0.5">
            ${_portalPublishState.isAllowlisted
              ? 'Cloud workspace sync & Student Portal publishing are active.'
              : 'Share this email with your department admin to enable cloud sync & publishing.'}
          </div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          ${_portalPublishState.isAllowlisted ? `
            <button type="button" data-action="openCloudBackupPanel" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition cursor-pointer">
              Cloud Sync
            </button>
          ` : ''}
          <button type="button" data-action="facultyPortalSignOut" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-white/80 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-white transition cursor-pointer">
            Sign Out
          </button>
        </div>
      </div>
    `;
    return;
  }

  const isFileProtocol = typeof window !== 'undefined' && window.location && window.location.protocol === 'file:';
  container.innerHTML = `
    <div class="p-3 rounded-xl bg-slate-50/90 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 space-y-2">
      <div class="flex items-center justify-between gap-2">
        <span class="text-[10px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">Instructor Portal Sign-In</span>
        <span class="text-[10px] text-slate-400">Google SSO</span>
      </div>
      ${isFileProtocol ? `
        <p class="text-[10px] text-amber-700 dark:text-amber-300 leading-relaxed">
          Open the hosted <code class="font-mono">https://</code> web app to sign in with your <code class="font-mono">@msugensan.edu.ph</code> Google account.
        </p>
      ` : `
        <button type="button" data-action="facultyPortalSignInGoogle" class="w-full py-2 px-3 rounded-lg text-xs font-bold bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer flex items-center justify-center gap-2 shadow-2xs">
          <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24"><path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"/><path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"/></svg>
          <span>Sign in with @msugensan.edu.ph Google</span>
        </button>
        <p class="text-[10px] text-slate-400 leading-relaxed">
          Sign in once to auto-fill your faculty email and publish grades to the Student Portal.
        </p>
      `}
    </div>
  `;
}

// Complete PKCE Google OAuth callback automatically when returning to index.html
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const _handleOAuthReturn = () => {
    try {
      // When the Faculty Access Gate is active, it owns OAuth callback
      // verification and will reject non-faculty/student accounts before boot.
      if (window.FacultyGate && typeof window.FacultyGate.isGateEnabled === 'function' && window.FacultyGate.isGateEnabled()) {
        return;
      }
      const params = new URLSearchParams(window.location.search || '');
      if (params.has('code')) {
        refreshPortalAuthAndStatus().then(() => {
          if (_portalPublishState.user && _portalPublishState.isAllowlisted && _portalPublishState.user.email) {
            if (!semesterConfig.facultyEmail) {
              semesterConfig.facultyEmail = _portalPublishState.user.email.toLowerCase();
              if (typeof saveAppState === 'function') saveAppState();
            }
            if (typeof showToast === 'function') {
              showToast(`Signed in as ${_portalPublishState.user.email}!`);
            }
          }
          if (window.history && typeof window.history.replaceState === 'function') {
            window.history.replaceState({}, document.title, window.location.pathname);
          }
        });
      }
    } catch (_) {}
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _handleOAuthReturn, { once: true });
  } else {
    _handleOAuthReturn();
  }
}

function renderStudentPortalPublishModal() {
  renderTermSettingsFacultyAuth();
  const body = document.getElementById('student-portal-publish-body');
  if (!body) return;

  const portalUrl = getStudentPortalUrl();
  const prefs = getPortalPrivacyPrefs();
  const allKeys = getAllAvailableSectionKeys();
  const roster = Array.isArray(studentRoster) ? studentRoster : [];

  // Auth panel (Google Workspace SSO only)
  let authHtml = '';
  if (_portalPublishState.user) {
    const badgeClass = _portalPublishState.isAllowlisted
      ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
      : 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800';
    authHtml = `
      <div class="p-3.5 rounded-xl border ${badgeClass} flex items-center justify-between gap-3 flex-wrap">
        <div class="min-w-0">
          <div class="text-xs font-extrabold uppercase tracking-wider">
            ${_portalPublishState.isAllowlisted
              ? (_portalPublishState.isAdmin ? 'Connected as Admin Instructor' : 'Connected as Instructor')
              : 'Instructor Access Pending Approval'}
          </div>
          <div class="text-sm font-mono font-bold truncate mt-0.5">${escapeHtml(_portalPublishState.user.email || '')}</div>
          ${!_portalPublishState.isAllowlisted
            ? '<div class="text-[11px] mt-1 leading-relaxed">Your @msugensan.edu.ph account is verified, but not yet on the faculty publishing allowlist. Share your email with your department portal admin to enable publishing.</div>'
            : '<div class="text-[10px] opacity-80 mt-0.5">Session is tab-scoped and clears automatically when you close this window.</div>'}
        </div>
        <button type="button" data-action="facultyPortalSignOut" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-white/80 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-white transition cursor-pointer">
          Sign Out
        </button>
      </div>
    `;
  } else {
    const isFileProtocol = typeof window !== 'undefined' && window.location && window.location.protocol === 'file:';
    authHtml = `
      <div class="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-3">
        <div class="text-xs font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">Step 1: Sign in with Institutional Google Account</div>
        ${isFileProtocol ? `
          <div class="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
            <strong>Running locally (file://):</strong> Google Sign-In requires the hosted <code class="font-mono">https://</code> web app. Open the hosted instructor site to publish grades securely via Google SSO.
          </div>
        ` : `
          <p class="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            Sign in with your <strong class="text-slate-700 dark:text-slate-200">@msugensan.edu.ph</strong> Google account. Your local gradebook stays private in your browser; only the sections you select below are published.
          </p>
          <button type="button" data-action="facultyPortalSignInGoogle" class="w-full py-2.5 px-4 rounded-xl text-xs font-bold bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer flex items-center justify-center gap-2.5 shadow-2xs">
            <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24"><path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"/><path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"/></svg>
            <span>Continue with @msugensan.edu.ph Google</span>
          </button>
        `}
      </div>
    `;
  }

  // Sections checklist
  const sectionRowsHtml = allKeys.map(secKey => {
    const secStudents = roster.filter(s => s && s.section === secKey);
    const validEmailCount = secStudents.filter(s => isAllowedInstitutionalEmail(s.email)).length;
    const missingCount = secStudents.length - validEmailCount;
    const checked = _portalPublishState.selectedSections.has(secKey);
    const pubInfo = _portalPublishState.publishedSectionsMap[secKey];
    const pubBadge = pubInfo
      ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300">Published ${new Date(pubInfo.published_at).toLocaleDateString()}</span>`
      : `<span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500">Not published</span>`;

    return `
      <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900/60">
        <label class="flex items-center gap-2.5 min-w-0 cursor-pointer flex-1">
          <input type="checkbox" ${checked ? 'checked' : ''} value="${escapeHtml(secKey)}" data-action-change="togglePortalSectionSelection" data-section-key="${escapeHtml(secKey)}" class="w-4 h-4 rounded accent-indigo-600 cursor-pointer">
          <div class="min-w-0">
            <div class="text-xs font-extrabold text-slate-800 dark:text-slate-100 truncate">${escapeHtml(secKey)}</div>
            <div class="text-[11px] text-slate-500 dark:text-slate-400">
              ${validEmailCount} student(s) ready${missingCount > 0 ? ` • <span class="text-amber-600 dark:text-amber-400 font-bold">${missingCount} non-MSU / missing email</span>` : ''}
            </div>
          </div>
        </label>
        <div class="flex items-center gap-2 shrink-0">
          ${pubBadge}
          ${pubInfo && _portalPublishState.isAllowlisted ? `
            <button type="button" data-action="unpublishPortalSection" data-section-key="${escapeHtml(secKey)}" class="text-[11px] font-bold text-rose-600 hover:underline cursor-pointer" title="Remove this section from Student Portal">
              Unpublish
            </button>
          ` : ''}
        </div>
      </div>
    `;
  }).join('');

  const resultHtml = _portalPublishState.lastPublishResult ? `
    <div class="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-900 dark:text-emerald-200 space-y-1">
      <div class="font-extrabold">Published ${_portalPublishState.lastPublishResult.students} student records across ${_portalPublishState.lastPublishResult.sections} section(s).</div>
      ${(_portalPublishState.lastPublishResult.warnings || []).length > 0
        ? `<ul class="list-disc pl-4 text-amber-700 dark:text-amber-300 mt-1">${_portalPublishState.lastPublishResult.warnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`
        : '<div class="text-[11px] opacity-80">Students can now sign in with their institutional Google account to view their scores & percentiles.</div>'}
    </div>
  ` : '';

  body.innerHTML = `
    <div class="space-y-4">
      <!-- Shareable Student Link -->
      <div class="p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/80 flex items-center justify-between gap-3 flex-wrap">
        <div class="min-w-0">
          <div class="text-[10px] font-extrabold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">Student Dashboard Link</div>
          <div class="text-xs font-mono text-indigo-950 dark:text-indigo-100 truncate mt-0.5">${escapeHtml(portalUrl)}</div>
        </div>
        <button type="button" data-action="copyStudentPortalLink" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-white dark:bg-slate-800 border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 transition cursor-pointer shrink-0">
          Copy Link
        </button>
      </div>

      ${authHtml}

      ${renderAdminAllowlistSection()}

      <!-- Sections to Publish -->
      <div class="space-y-2">
        <div class="flex items-center justify-between">
          <div class="text-xs font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">Step 2: Select Sections to Publish</div>
          <div class="flex items-center gap-2 text-[11px] font-bold">
            <button type="button" data-action="selectAllPortalSections" data-mode="all" class="app-themed-link cursor-pointer">Select All</button>
            <span class="text-slate-300 dark:text-slate-600">|</span>
            <button type="button" data-action="selectAllPortalSections" data-mode="none" class="text-slate-500 hover:underline cursor-pointer">Clear</button>
          </div>
        </div>
        <div class="space-y-1.5 max-h-52 overflow-y-auto pr-1">
          ${sectionRowsHtml || '<div class="text-xs text-slate-500 p-3 text-center">No course sections configured yet.</div>'}
        </div>
      </div>

      <!-- Privacy Controls -->
      <div class="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5">
        <div class="text-xs font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">Privacy & Ranking Settings</div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
          <label class="flex items-center gap-2 cursor-pointer">
            <input id="portal-pref-percentile" type="checkbox" ${prefs.showPercentile ? 'checked' : ''} data-action-change="onPortalPrivacyPrefChange" class="w-4 h-4 rounded accent-indigo-600">
            <span class="font-medium text-slate-700 dark:text-slate-200">Show Percentiles (e.g. 88th %ile)</span>
          </label>
          <label class="flex items-center gap-2 cursor-pointer">
            <input id="portal-pref-exact-rank" type="checkbox" ${prefs.showExactRank ? 'checked' : ''} data-action-change="onPortalPrivacyPrefChange" class="w-4 h-4 rounded accent-indigo-600">
            <span class="font-medium text-slate-700 dark:text-slate-200">Show Exact Rank (#4 of 35)</span>
          </label>
          <label class="flex items-center gap-2 cursor-pointer">
            <input id="portal-pref-class-avg" type="checkbox" ${prefs.showClassAvg ? 'checked' : ''} data-action-change="onPortalPrivacyPrefChange" class="w-4 h-4 rounded accent-indigo-600">
            <span class="font-medium text-slate-700 dark:text-slate-200">Show Anonymized Class Avg & Median</span>
          </label>
          <label class="flex items-center gap-2">
            <span class="font-medium text-slate-700 dark:text-slate-200">Min Cohort Size:</span>
            <input id="portal-pref-min-cohort" type="number" min="1" max="50" value="${prefs.minCohortSize}" data-action-change="onPortalPrivacyPrefChange" class="w-16 px-2 py-1 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-mono">
          </label>
        </div>
        <div class="text-[11px] text-slate-500 dark:text-slate-400">
          Private faculty notes are never uploaded. Disabled stats and ranks are stripped before upload, and Row-Level Security guarantees students can strictly view only their own records.
        </div>
      </div>

      ${resultHtml}

      <!-- Publish Action -->
      <div class="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
        <button type="button" data-action="closeStudentPortalPublishModal" class="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer">
          Close
        </button>
        <button type="button" data-action="publishSelectedSectionsToPortal" ${(!_portalPublishState.isAllowlisted || _portalPublishState.isPublishing || _portalPublishState.selectedSections.size === 0) ? 'disabled' : ''} class="px-5 py-2 rounded-xl text-xs font-bold app-themed-btn-primary disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer flex items-center gap-2">
          ${_portalPublishState.isPublishing ? '<span class="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin"></span> Publishing...' : `Publish ${_portalPublishState.selectedSections.size} Section(s)`}
        </button>
      </div>
    </div>
  `;
}

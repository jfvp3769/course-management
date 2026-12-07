/* ===========================================================================
 * STUDENT PERFORMANCE DASHBOARD APPLICATION (student.html)
 * ---------------------------------------------------------------------------
 * Authenticates students via Supabase Auth (Email OTP / Magic Link or Google)
 * and renders strictly their own published records + anonymized class
 * percentiles with Section vs. Subject-Wide toggle and What-If estimator.
 * ======================================================================== */

(function () {
  'use strict';

  const THEME_KEY = 'STUDENT_PORTAL_THEME';

  const state = {
    user: null,
    isInstructor: false,
    allRecords: [],          // All returned student_records (for students: only own; for instructor: all published)
    records: [],             // Records currently displayed (for instructor: filtered to selected preview student)
    previewSectionKey: 'all',
    previewStudentEmail: '',
    showPasswordForm: false,
    passwordMsg: '',
    passwordMsgTone: 'info',
    selectedRecordId: null,
    cohortScope: 'section',  // 'section' | 'subject'
    activeViewTab: 'breakdown', // 'breakdown' | 'whatif'
    otpEmail: '',
    whatIfScores: {}         // subId -> simulated numeric score
  };

  function escapeHtml(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatOrdinal(n) {
    const num = Math.round(Number(n) || 0);
    const mod100 = num % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${num}th`;
    switch (num % 10) {
      case 1: return `${num}st`;
      case 2: return `${num}nd`;
      case 3: return `${num}rd`;
      default: return `${num}th`;
    }
  }

  function getPercentileTone(pct) {
    const p = Number(pct);
    if (!Number.isFinite(p)) {
      return 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700';
    }
    if (p >= 75) return 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';
    if (p >= 50) return 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800';
    if (p >= 25) return 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800';
    return 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800';
  }

  function getGradeTone(grade, status) {
    const g = String(grade || '');
    const n = parseFloat(g);
    if (g === 'WDRW' || g === 'DRP') return 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-600';
    if (g === 'INC' || status === 'Incomplete') return 'bg-orange-50 dark:bg-orange-950/60 text-orange-700 dark:text-orange-300 border-orange-300 dark:border-orange-700';
    if (g === '5.00' || status === 'Failed' || (!isNaN(n) && n > 3.0)) return 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-300 dark:border-rose-700';
    if (!isNaN(n) && n <= 1.75) return 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700';
    if (!isNaN(n) && n <= 2.50) return 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border-blue-300 dark:border-blue-700';
    return 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-700';
  }

  function evaluateScaleGrade(total, scale) {
    const num = parseFloat(total) || 0;
    const sorted = [...(scale || [])].sort((a, b) => b.min - a.min);
    for (const item of sorted) {
      if (num >= item.min) {
        return {
          grade: item.grade,
          status: item.status || (item.grade === 'INC' ? 'Incomplete' : (item.grade === '5.00' ? 'Failed' : 'Passed'))
        };
      }
    }
    return { grade: '5.00', status: 'Failed' };
  }

  function computeSimulatedGrade(config, scale, baseScores, overrides) {
    let weightedTotal = 0;
    const catTotals = {};
    (config.categories || []).forEach(cat => {
      const catWeight = parseFloat(cat.weight) || 0;
      let catPct = 0;
      if (cat.subActivities && cat.subActivities.length > 0) {
        let subWeightedSum = 0;
        cat.subActivities.forEach(sub => {
          const maxScore = (sub.maxScore && sub.maxScore > 0) ? sub.maxScore : 100;
          const subWeight = parseFloat(sub.weight) || 0;
          const raw = overrides[sub.id] !== undefined ? Number(overrides[sub.id]) : (Number(baseScores[sub.id]) || 0);
          const ratio = maxScore > 0 ? Math.max(0, raw) / maxScore : 0;
          subWeightedSum += ratio * (subWeight / 100);
        });
        catPct = subWeightedSum * 100;
      }
      catTotals[cat.id] = Math.round(catPct * 100) / 100;
      weightedTotal += catPct * (catWeight / 100);
    });
    const total = Math.round(weightedTotal * 100) / 100;
    const mapped = evaluateScaleGrade(total, scale);
    return { total, catTotals, grade: mapped.grade, status: mapped.status };
  }

  // Theme management
  function applyTheme(dark) {
    document.documentElement.classList.toggle('dark', dark);
    const sun = document.getElementById('sp-theme-icon-sun');
    const moon = document.getElementById('sp-theme-icon-moon');
    if (sun && moon) {
      sun.classList.toggle('hidden', !dark);
      moon.classList.toggle('hidden', dark);
    }
    try { localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light'); } catch (_) {}
  }

  function initTheme() {
    let saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (_) {}
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(saved ? saved === 'dark' : prefersDark);

    const btn = document.getElementById('sp-theme-toggle');
    if (btn) {
      btn.addEventListener('click', () => {
        applyTheme(!document.documentElement.classList.contains('dark'));
      });
    }
  }

  function showAuthAlert(message, tone = 'info') {
    const el = document.getElementById('sp-auth-alert');
    if (!el) return;
    if (!message) {
      el.classList.add('hidden');
      return;
    }
    const classes = {
      info: 'bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200 border-blue-200 dark:border-blue-800',
      success: 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800',
      error: 'bg-rose-50 dark:bg-rose-950/50 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
    };
    el.className = `p-3 rounded-xl text-xs font-medium border ${classes[tone] || classes.info}`;
    el.textContent = message;
    el.classList.remove('hidden');
  }

  function showView(viewName) {
    document.getElementById('sp-loading')?.classList.toggle('hidden', viewName !== 'loading');
    document.getElementById('sp-auth-view')?.classList.toggle('hidden', viewName !== 'auth');
    document.getElementById('sp-dashboard-view')?.classList.toggle('hidden', viewName !== 'dashboard');
    document.getElementById('sp-signout-btn')?.classList.toggle('hidden', viewName !== 'dashboard');
  }

  function syncVisibleRecords() {
    if (!state.isInstructor) {
      state.records = state.allRecords;
    } else {
      const pool = state.previewSectionKey === 'all'
        ? state.allRecords
        : state.allRecords.filter(r => r.published_sections && r.published_sections.section_key === state.previewSectionKey);

      const uniqueEmails = [...new Set(pool.map(r => r.student_email))];
      if (!state.previewStudentEmail || !uniqueEmails.includes(state.previewStudentEmail)) {
        state.previewStudentEmail = uniqueEmails[0] || '';
      }
      state.records = state.previewStudentEmail
        ? state.allRecords.filter(r => r.student_email === state.previewStudentEmail)
        : [];
    }

    if (state.records.length > 0) {
      if (!state.selectedRecordId || !state.records.some(r => r.id === state.selectedRecordId)) {
        state.selectedRecordId = state.records[0].id;
      }
    } else {
      state.selectedRecordId = null;
    }
  }

  async function loadStudentRecords() {
    showView('loading');
    try {
      const sb = await getPortalSupabaseClient();

      // Check if signed-in user is an allowlisted instructor (strictly own-row RLS on faculty_accounts)
      state.isInstructor = false;
      if (state.user && state.user.email) {
        try {
          const { data: facRow } = await sb
            .from('faculty_accounts')
            .select('email')
            .eq('email', state.user.email.toLowerCase())
            .maybeSingle();
          state.isInstructor = Boolean(facRow);
        } catch (_) {
          state.isInstructor = false;
        }
      }

      const { data, error } = await sb
        .from('student_records')
        .select(`
          id,
          section_id,
          student_id_number,
          student_email,
          first_name,
          last_name,
          status_override,
          scores,
          category_totals,
          weighted_total,
          official_grade,
          grade_status,
          section_rank,
          section_total,
          section_percentile,
          subject_rank,
          subject_total,
          subject_percentile,
          activity_rankings,
          published_at,
          published_sections (
            id,
            semester_key,
            school_name,
            school_logo,
            course_code,
            course_title,
            section_name,
            section_key,
            color_theme,
            grading_config,
            grading_scale,
            privacy_settings,
            section_stats,
            subject_stats,
            published_at
          )
        `)
        .order('last_name', { ascending: true });

      if (error) throw error;

      state.allRecords = (data || []).filter(r => r && r.published_sections);
      syncVisibleRecords();

      if (state.allRecords.length > 0) {
        const firstSec = state.allRecords[0].published_sections;
        const schoolNameEl = document.getElementById('sp-school-name');
        const semEl = document.getElementById('sp-semester-label');
        const logoEl = document.getElementById('sp-school-logo');
        if (schoolNameEl && firstSec.school_name) schoolNameEl.textContent = firstSec.school_name;
        if (semEl && firstSec.semester_key) semEl.textContent = firstSec.semester_key;
        if (logoEl && firstSec.school_logo) logoEl.src = firstSec.school_logo;
      }

      renderDashboard();
      showView('dashboard');
    } catch (err) {
      console.error('[StudentPortal] Failed to load records:', err);
      showView('dashboard');
      const root = document.getElementById('sp-dashboard-view');
      if (root) {
        root.innerHTML = `
          <div class="sp-card p-6 text-center space-y-2 max-w-lg mx-auto">
            <div class="text-sm font-black text-rose-600 dark:text-rose-400">Could not load your dashboard</div>
            <div class="text-xs text-slate-500 dark:text-slate-400">${escapeHtml(err.message || 'Please refresh and try again.')}</div>
          </div>
        `;
      }
    }
  }

  function renderRankBadge(rankObj, privacy) {
    if (!rankObj || !privacy.showPercentile) {
      return '<span class="text-[11px] text-slate-400">—</span>';
    }
    const tone = getPercentileTone(rankObj.percentile);
    const rankStr = privacy.showExactRank ? ` • #${rankObj.rank}/${rankObj.total}` : '';
    return `
      <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border ${tone}" title="Scored higher than or equal to ${rankObj.percentile}% of the cohort">
        <span>${formatOrdinal(rankObj.percentile)} %ile</span>
        <span class="opacity-75 font-semibold">(Top ${rankObj.topPct}%${rankStr})</span>
      </span>
    `;
  }

  function renderDistributionBar(studentScore, stats) {
    if (!stats || !stats.count || stats.max <= stats.min) return '';
    const min = stats.min;
    const max = stats.max;
    const span = Math.max(1, max - min);
    const toPct = (v) => Math.max(0, Math.min(100, ((v - min) / span) * 100));

    const p25Left = toPct(stats.p25);
    const p75Left = toPct(stats.p75);
    const medLeft = toPct(stats.median);
    const youLeft = toPct(studentScore);

    return `
      <div class="sp-card p-4 sm:p-5 space-y-3">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <div class="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">Where You Stand in the Cohort</div>
            <div class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Anonymized class spread (Min → 25th → Median → 75th → Max)</div>
          </div>
          <div class="flex items-center gap-3 text-[11px] font-mono">
            <span class="text-slate-500 dark:text-slate-400">Median: <strong class="text-slate-800 dark:text-slate-100">${stats.median.toFixed(1)}%</strong></span>
            <span class="text-slate-500 dark:text-slate-400">Avg: <strong class="text-slate-800 dark:text-slate-100">${stats.mean.toFixed(1)}%</strong></span>
          </div>
        </div>
        <div class="pt-3 pb-2 px-1">
          <div class="sp-dist-track">
            <div class="sp-dist-iqr" style="left:${p25Left.toFixed(1)}%; width:${Math.max(2, p75Left - p25Left).toFixed(1)}%;" title="Middle 50% of class (${stats.p25.toFixed(1)}% – ${stats.p75.toFixed(1)}%)"></div>
            <div class="sp-dist-median" style="left:${medLeft.toFixed(1)}%;" title="Class Median: ${stats.median.toFixed(1)}%"></div>
            <div class="sp-dist-you" style="left:${youLeft.toFixed(1)}%;" title="Your Score: ${Number(studentScore).toFixed(2)}%"></div>
          </div>
          <div class="flex items-center justify-between text-[10px] font-mono text-slate-400 mt-2">
            <span>Min ${min.toFixed(1)}%</span>
            <span>Q1 ${stats.p25.toFixed(1)}%</span>
            <span>Med ${stats.median.toFixed(1)}%</span>
            <span>Q3 ${stats.p75.toFixed(1)}%</span>
            <span>Max ${max.toFixed(1)}%</span>
          </div>
        </div>
      </div>
    `;
  }

  function renderInstructorPreviewBar() {
    if (!state.isInstructor) return '';

    const sectionKeys = [...new Set(state.allRecords.map(r => r.published_sections.section_key))].sort();
    const pool = state.previewSectionKey === 'all'
      ? state.allRecords
      : state.allRecords.filter(r => r.published_sections.section_key === state.previewSectionKey);

    // Unique students in current filter pool
    const studentMap = new Map();
    pool.forEach(r => {
      if (!studentMap.has(r.student_email)) {
        studentMap.set(r.student_email, r);
      }
    });
    const students = [...studentMap.values()].sort((a, b) =>
      `${a.last_name}, ${a.first_name}`.localeCompare(`${b.last_name}, ${b.first_name}`)
    );

    const passMsgClass = state.passwordMsgTone === 'error'
      ? 'text-rose-700 dark:text-rose-300'
      : 'text-emerald-700 dark:text-emerald-300';

    return `
      <div class="sp-card p-3.5 sm:p-4 bg-indigo-50/80 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800 space-y-3 no-print">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2">
            <span class="px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-indigo-600 text-white">Instructor Preview</span>
            <span class="text-xs font-bold text-indigo-950 dark:text-indigo-100">Viewing as student (${students.length} published)</span>
          </div>
          <button type="button" id="sp-toggle-pass-btn" class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white dark:bg-slate-800 border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-slate-700 transition cursor-pointer">
            ${state.showPasswordForm ? 'Hide Password Setup' : 'Set Local Publish Password'}
          </button>
        </div>

        ${state.showPasswordForm ? `
          <form id="sp-set-password-form" class="p-3 rounded-xl bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800 space-y-2">
            <div class="text-[11px] text-slate-600 dark:text-slate-300">
              Set a password for <strong>${escapeHtml(state.user?.email || '')}</strong> so you can sign in and publish directly from your local <code class="font-mono">file:///index.html</code> without Google redirects.
            </div>
            <div class="flex flex-col sm:flex-row gap-2">
              <input id="sp-new-faculty-password" type="password" minlength="6" required placeholder="New password (min 6 characters)" class="flex-1 px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100">
              <button type="submit" class="px-3.5 py-1.5 rounded-lg text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer shrink-0">Save Password</button>
            </div>
            ${state.passwordMsg ? `<div class="text-[11px] font-bold ${passMsgClass}">${escapeHtml(state.passwordMsg)}</div>` : ''}
          </form>
        ` : ''}

        ${students.length > 0 ? `
          <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <select id="sp-preview-section-select" class="px-3 py-1.5 text-xs font-bold rounded-lg border border-indigo-200 dark:border-indigo-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100">
              <option value="all" ${state.previewSectionKey === 'all' ? 'selected' : ''}>All Published Sections (${sectionKeys.length})</option>
              ${sectionKeys.map(k => `<option value="${escapeHtml(k)}" ${state.previewSectionKey === k ? 'selected' : ''}>${escapeHtml(k)}</option>`).join('')}
            </select>
            <select id="sp-preview-student-select" class="flex-1 px-3 py-1.5 text-xs font-bold rounded-lg border border-indigo-200 dark:border-indigo-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100">
              ${students.map(s => `
                <option value="${escapeHtml(s.student_email)}" ${state.previewStudentEmail === s.student_email ? 'selected' : ''}>
                  ${escapeHtml(s.last_name)}, ${escapeHtml(s.first_name)} (${escapeHtml(s.student_id_number)}) — ${escapeHtml(s.official_grade)} (${Number(s.weighted_total).toFixed(1)}%)
                </option>
              `).join('')}
            </select>
            <div class="flex items-center gap-1 shrink-0">
              <button type="button" id="sp-preview-prev" class="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-700 text-slate-700 dark:text-slate-200 hover:bg-indigo-50 cursor-pointer">◀ Prev</button>
              <button type="button" id="sp-preview-next" class="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-700 text-slate-700 dark:text-slate-200 hover:bg-indigo-50 cursor-pointer">Next ▶</button>
            </div>
          </div>
        ` : `
          <div class="text-xs text-indigo-800 dark:text-indigo-200">
            No sections have been published yet. Click <strong>Set Local Publish Password</strong> above, then publish your sections from <code class="font-mono">index.html</code> → <strong>Class Record &amp; Roster → More Actions → Publish to Student Portal</strong>.
          </div>
        `}
      </div>
    `;
  }

  function renderDashboard() {
    const root = document.getElementById('sp-dashboard-view');
    if (!root) return;

    const userEmail = state.user ? (state.user.email || '') : '';
    const instructorBarHtml = renderInstructorPreviewBar();

    if (state.records.length === 0) {
      root.innerHTML = `
        ${instructorBarHtml}
        <div class="sp-card p-8 text-center max-w-lg mx-auto space-y-3">
          <div class="w-12 h-12 rounded-2xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 border border-amber-200 dark:border-amber-800 flex items-center justify-center mx-auto">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
          </div>
          <h2 class="text-base font-black text-slate-900 dark:text-slate-100">${state.isInstructor ? 'Ready to Preview Student Dashboards' : 'No Published Grades Found Yet'}</h2>
          <p class="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            ${state.isInstructor
              ? 'Publish at least one section from your Faculty Portal and every student will appear in the Instructor Preview dropdown above.'
              : `You are signed in as <span class="font-mono font-bold text-slate-700 dark:text-slate-200">${escapeHtml(userEmail)}</span>, but no published subject records match this email yet. Please check with your instructor that grades have been published and that your roster email matches this address.`}
          </p>
        </div>
      `;
      bindInstructorPreviewEvents();
      return;
    }

    const activeRec = state.records.find(r => r.id === state.selectedRecordId) || state.records[0];
    const sec = activeRec.published_sections;
    const privacy = Object.assign({ showPercentile: true, showExactRank: true, showClassAvg: true, minCohortSize: 5 }, sec.privacy_settings || {});
    const hasSubjectScope = Boolean(sec.subject_stats && sec.subject_stats.sectionCount > 1);
    const scope = (state.cohortScope === 'subject' && hasSubjectScope) ? 'subject' : 'section';

    const overallStats = scope === 'subject' && sec.subject_stats ? sec.subject_stats.overall : (sec.section_stats ? sec.section_stats.overall : null);
    const overallRank = scope === 'subject'
      ? (activeRec.subject_percentile !== null && activeRec.subject_percentile !== undefined
        ? { rank: activeRec.subject_rank, total: activeRec.subject_total, percentile: Number(activeRec.subject_percentile), topPct: Math.max(1, Math.round((activeRec.subject_rank / Math.max(1, activeRec.subject_total)) * 100)) }
        : null)
      : (activeRec.section_percentile !== null && activeRec.section_percentile !== undefined
        ? { rank: activeRec.section_rank, total: activeRec.section_total, percentile: Number(activeRec.section_percentile), topPct: Math.max(1, Math.round((activeRec.section_rank / Math.max(1, activeRec.section_total)) * 100)) }
        : null);

    const weightedNum = Number(activeRec.weighted_total) || 0;
    const avgDelta = overallStats ? (weightedNum - overallStats.mean) : 0;
    const deltaStr = avgDelta >= 0 ? `+${avgDelta.toFixed(1)}% vs avg` : `${avgDelta.toFixed(1)}% vs avg`;
    const deltaClass = avgDelta >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400';
    const gradeTone = getGradeTone(activeRec.official_grade, activeRec.grade_status);
    const publishedDate = new Date(activeRec.published_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

    // Multi-subject selector cards
    const subjectSwitcherHtml = state.records.length > 1 ? `
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 no-print">
        ${state.records.map(rec => {
          const s = rec.published_sections;
          const isAct = rec.id === activeRec.id;
          return `
            <button type="button" data-select-record="${escapeHtml(rec.id)}" data-active="${isAct}" class="sp-subject-pill sp-card p-3.5 text-left flex items-center justify-between gap-3 cursor-pointer">
              <div class="min-w-0">
                <div class="text-xs font-black text-slate-900 dark:text-slate-100 truncate">${escapeHtml(s.course_code)} <span class="font-semibold text-slate-400">• ${escapeHtml(s.section_name)}</span></div>
                <div class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">${escapeHtml(s.course_title)}</div>
              </div>
              <div class="text-right shrink-0">
                <div class="text-sm font-black font-mono text-slate-900 dark:text-slate-100">${escapeHtml(rec.official_grade)}</div>
                <div class="text-[10px] font-mono text-slate-500">${Number(rec.weighted_total).toFixed(1)}%</div>
              </div>
            </button>
          `;
        }).join('')}
      </div>
    ` : '';

    // Category breakdown & itemized activities
    const config = sec.grading_config || { categories: [] };
    const rankings = activeRec.activity_rankings || { categories: {}, activities: {} };
    const catStatsMap = (scope === 'subject' && sec.subject_stats ? sec.subject_stats.categories : (sec.section_stats ? sec.section_stats.categories : {})) || {};
    const actStatsMap = (scope === 'subject' && sec.subject_stats ? sec.subject_stats.activities : (sec.section_stats ? sec.section_stats.activities : {})) || {};

    const categoriesHtml = (config.categories || []).map(cat => {
      const catRec = rankings.categories ? rankings.categories[cat.id] : null;
      const catPct = catRec ? Number(catRec.pct) : (Number(activeRec.category_totals?.[cat.id]) || 0);
      const catRank = catRec ? catRec[scope] : null;
      const catAvg = catStatsMap[cat.id] ? Number(catStatsMap[cat.id].mean) : null;
      const catBarWidth = Math.max(0, Math.min(100, catPct));

      const rowsHtml = (cat.subActivities || []).map(sub => {
        const actRec = rankings.activities ? rankings.activities[sub.id] : null;
        const maxScore = actRec ? actRec.maxScore : (sub.maxScore || 100);
        const rawScore = actRec ? actRec.score : (Number(activeRec.scores?.[sub.id]) || 0);
        const pct = actRec ? actRec.pct : (maxScore > 0 ? Math.round((rawScore / maxScore) * 1000) / 10 : 0);
        const actRank = actRec ? actRec[scope] : null;
        const st = actStatsMap[sub.id];
        const avgDisplay = st
          ? (scope === 'subject' ? `${Number(st.mean).toFixed(1)}%` : `${Number(st.mean).toFixed(1)}/${maxScore} (${Number(st.meanPct).toFixed(0)}%)`)
          : '—';

        return `
          <tr class="border-t border-slate-100 dark:border-slate-800/80 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition">
            <td class="py-2.5 px-3 text-xs font-bold text-slate-800 dark:text-slate-100">
              ${escapeHtml(sub.name)}
              <span class="text-[10px] font-normal text-slate-400 ml-1">(${sub.weight}% of ${escapeHtml(cat.name)})</span>
            </td>
            <td class="py-2.5 px-3 text-xs font-mono font-bold text-slate-900 dark:text-slate-100 text-right whitespace-nowrap">
              ${rawScore} <span class="text-slate-400 font-normal">/ ${maxScore}</span>
              <span class="ml-1.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">(${pct.toFixed(1)}%)</span>
            </td>
            ${privacy.showClassAvg ? `<td class="py-2.5 px-3 text-xs font-mono text-slate-500 dark:text-slate-400 text-right whitespace-nowrap hidden sm:table-cell">${avgDisplay}</td>` : ''}
            <td class="py-2.5 px-3 text-right whitespace-nowrap">
              ${renderRankBadge(actRank, privacy)}
            </td>
          </tr>
        `;
      }).join('');

      return `
        <div class="sp-card overflow-hidden">
          <div class="px-4 py-3 bg-slate-50/80 dark:bg-slate-800/60 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-3 flex-wrap">
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <h3 class="text-sm font-black text-slate-900 dark:text-slate-100">${escapeHtml(cat.name)}</h3>
                <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">${cat.weight}% weight</span>
              </div>
              <div class="mt-1.5 flex items-center gap-2.5">
                <div class="w-28 sm:w-36 h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                  <div class="h-full rounded-full bg-indigo-600 dark:bg-indigo-400" style="width:${catBarWidth.toFixed(1)}%"></div>
                </div>
                <span class="text-xs font-mono font-extrabold text-slate-800 dark:text-slate-100">${catPct.toFixed(1)}%</span>
                ${privacy.showClassAvg && catAvg !== null ? `<span class="text-[11px] text-slate-500 dark:text-slate-400 font-mono">Avg ${catAvg.toFixed(1)}%</span>` : ''}
              </div>
            </div>
            <div class="shrink-0">
              ${renderRankBadge(catRank, privacy)}
            </div>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-left border-collapse">
              <thead>
                <tr class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 border-b border-slate-100 dark:border-slate-800">
                  <th class="py-2 px-3">Activity / Exam</th>
                  <th class="py-2 px-3 text-right">Your Score</th>
                  ${privacy.showClassAvg ? '<th class="py-2 px-3 text-right hidden sm:table-cell">Class Avg</th>' : ''}
                  <th class="py-2 px-3 text-right">Standing (${scope === 'subject' ? 'All Sections' : 'Section'})</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml}
              </tbody>
            </table>
          </div>
        </div>
      `;
    }).join('');

    // What-If Simulator View
    const simResult = computeSimulatedGrade(config, sec.grading_scale || [], activeRec.scores || {}, state.whatIfScores);
    const simTone = getGradeTone(simResult.grade, simResult.status);
    const whatIfHtml = `
      <div class="space-y-4">
        <div class="sp-card p-4 sm:p-5 flex items-center justify-between gap-4 flex-wrap bg-indigo-50/50 dark:bg-indigo-950/30 border-indigo-200 dark:border-indigo-800/80">
          <div>
            <div class="text-xs font-extrabold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">Projected Grade (What-If Simulator)</div>
            <div class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Adjust any slider below to see how upcoming scores affect your final grade. Changes are local to your browser.</div>
          </div>
          <div class="flex items-center gap-3">
            <div class="text-right">
              <div id="sp-sim-total" class="text-lg font-black font-mono text-slate-900 dark:text-slate-100">${simResult.total.toFixed(2)}%</div>
              <div class="text-[10px] text-slate-500">Projected Weighted</div>
            </div>
            <div id="sp-sim-grade" class="px-3 py-1.5 rounded-xl text-base font-black font-mono border ${simTone}">
              ${escapeHtml(simResult.grade)}
            </div>
            <button type="button" id="sp-reset-whatif" class="px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 cursor-pointer">
              Reset
            </button>
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          ${(config.categories || []).map(cat => `
            <div class="sp-card p-4 space-y-3">
              <div class="flex items-center justify-between">
                <div class="text-xs font-black text-slate-800 dark:text-slate-100">${escapeHtml(cat.name)} <span class="text-slate-400 font-semibold">(${cat.weight}%)</span></div>
                <div id="sp-sim-cat-${escapeHtml(cat.id)}" class="text-xs font-mono font-bold text-indigo-600 dark:text-indigo-400">${(simResult.catTotals[cat.id] || 0).toFixed(1)}%</div>
              </div>
              <div class="space-y-2.5">
                ${(cat.subActivities || []).map(sub => {
                  const maxScore = (sub.maxScore && sub.maxScore > 0) ? sub.maxScore : 100;
                  const val = state.whatIfScores[sub.id] !== undefined ? Number(state.whatIfScores[sub.id]) : (Number(activeRec.scores?.[sub.id]) || 0);
                  return `
                    <div class="space-y-1">
                      <div class="flex items-center justify-between text-xs">
                        <span class="font-medium text-slate-700 dark:text-slate-300">${escapeHtml(sub.name)}</span>
                        <span id="sp-sim-val-${escapeHtml(sub.id)}" class="font-mono font-bold text-slate-900 dark:text-slate-100">${val} / ${maxScore}</span>
                      </div>
                      <input type="range" min="0" max="${maxScore}" step="1" value="${val}" data-sim-sub="${escapeHtml(sub.id)}" data-sim-max="${maxScore}" class="sp-slider w-full cursor-pointer">
                    </div>
                  `;
                }).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;

    root.innerHTML = `
      ${instructorBarHtml}

      <!-- Student Identity Banner -->
      <div class="flex items-start sm:items-center justify-between gap-3 flex-wrap">
        <div>
          <div class="flex items-center gap-2 flex-wrap">
            <h1 class="text-xl sm:text-2xl font-black tracking-tight text-slate-900 dark:text-slate-100">
              ${escapeHtml(activeRec.first_name)} ${escapeHtml(activeRec.last_name)}
            </h1>
            <span class="px-2 py-0.5 rounded-md text-xs font-mono font-bold bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
              ${escapeHtml(activeRec.student_id_number)}
            </span>
          </div>
          <div class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            ${escapeHtml(sec.course_code)} — ${escapeHtml(sec.course_title)} • Section <strong>${escapeHtml(sec.section_name)}</strong>
          </div>
        </div>

        <div class="flex items-center gap-2 flex-wrap no-print">
          ${hasSubjectScope ? `
            <div class="inline-flex rounded-xl p-1 bg-slate-200/70 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold">
              <button type="button" data-scope="section" class="px-3 py-1 rounded-lg transition cursor-pointer ${scope === 'section' ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs' : 'text-slate-600 dark:text-slate-400'}">
                My Section
              </button>
              <button type="button" data-scope="subject" class="px-3 py-1 rounded-lg transition cursor-pointer ${scope === 'subject' ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs' : 'text-slate-600 dark:text-slate-400'}">
                All ${escapeHtml(sec.course_code)} (${sec.subject_stats.sectionCount} Sec)
              </button>
            </div>
          ` : ''}
        </div>
      </div>

      ${subjectSwitcherHtml}

      <!-- Executive KPI Cards -->
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div class="sp-card p-4">
          <div class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Weighted Score</div>
          <div class="text-2xl font-black font-mono text-slate-900 dark:text-slate-100 mt-1">${weightedNum.toFixed(2)}%</div>
          ${privacy.showClassAvg && overallStats ? `<div class="text-[11px] font-bold mt-1 ${deltaClass}">${deltaStr}</div>` : '<div class="text-[11px] text-slate-400 mt-1">Current standing</div>'}
        </div>

        <div class="sp-card p-4">
          <div class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Official Grade</div>
          <div class="mt-1 flex items-center gap-2 flex-wrap">
            <span class="text-2xl font-black font-mono text-slate-900 dark:text-slate-100">${escapeHtml(activeRec.official_grade)}</span>
            <span class="text-[11px] font-bold px-2 py-0.5 rounded-full border ${gradeTone}">${escapeHtml(activeRec.grade_status)}</span>
          </div>
          <div class="text-[11px] text-slate-400 mt-1">${activeRec.status_override ? `Status: ${escapeHtml(activeRec.status_override)}` : 'Based on course scale'}</div>
        </div>

        <div class="sp-card p-4">
          <div class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">${scope === 'subject' ? 'Subject Percentile' : 'Section Percentile'}</div>
          ${overallRank && privacy.showPercentile ? `
            <div class="text-2xl font-black font-mono text-indigo-600 dark:text-indigo-400 mt-1">${formatOrdinal(overallRank.percentile)}</div>
            <div class="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mt-1">
              Top ${overallRank.topPct}%${privacy.showExactRank ? ` • Rank #${overallRank.rank} of ${overallRank.total}` : ''}
            </div>
          ` : `
            <div class="text-lg font-black text-slate-400 mt-1">—</div>
            <div class="text-[11px] text-slate-400 mt-1">Hidden or cohort too small</div>
          `}
        </div>

        <div class="sp-card p-4">
          <div class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Last Published</div>
          <div class="text-sm font-extrabold text-slate-800 dark:text-slate-100 mt-1.5 leading-snug">${escapeHtml(publishedDate)}</div>
          <div class="text-[11px] text-slate-400 mt-1">Verified instructor release</div>
        </div>
      </div>

      ${privacy.showClassAvg ? renderDistributionBar(weightedNum, overallStats) : ''}

      <!-- Sub-View Switcher: Breakdown vs What-If -->
      <div class="flex items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2 no-print">
        <div class="flex items-center gap-1.5">
          <button type="button" data-view-tab="breakdown" class="px-3.5 py-1.5 rounded-xl text-xs font-extrabold transition cursor-pointer ${state.activeViewTab === 'breakdown' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800'}">
            Scores &amp; Percentiles
          </button>
          <button type="button" data-view-tab="whatif" class="px-3.5 py-1.5 rounded-xl text-xs font-extrabold transition cursor-pointer ${state.activeViewTab === 'whatif' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800'}">
            What-If Grade Estimator
          </button>
        </div>
        <button type="button" id="sp-print-btn" class="px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer">
          Print Summary
        </button>
      </div>

      ${state.activeViewTab === 'whatif' ? whatIfHtml : `<div class="space-y-4">${categoriesHtml}</div>`}
    `;

    bindInstructorPreviewEvents();
    bindDashboardEvents(activeRec);
  }

  function bindInstructorPreviewEvents() {
    if (!state.isInstructor) return;

    const toggleBtn = document.getElementById('sp-toggle-pass-btn');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        state.showPasswordForm = !state.showPasswordForm;
        state.passwordMsg = '';
        renderDashboard();
      });
    }

    const passForm = document.getElementById('sp-set-password-form');
    if (passForm) {
      passForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const pwd = document.getElementById('sp-new-faculty-password')?.value || '';
        if (pwd.length < 6) return;
        try {
          const sb = await getPortalSupabaseClient();
          const { error } = await sb.auth.updateUser({ password: pwd });
          if (error) throw error;
          state.passwordMsg = 'Password saved! You can now sign in with Email + Password in your local index.html Publish modal.';
          state.passwordMsgTone = 'success';
          renderDashboard();
        } catch (err) {
          state.passwordMsg = err.message || 'Could not update password.';
          state.passwordMsgTone = 'error';
          renderDashboard();
        }
      });
    }

    const secSelect = document.getElementById('sp-preview-section-select');
    if (secSelect) {
      secSelect.addEventListener('change', () => {
        state.previewSectionKey = secSelect.value;
        state.previewStudentEmail = '';
        state.whatIfScores = {};
        syncVisibleRecords();
        renderDashboard();
      });
    }

    const stuSelect = document.getElementById('sp-preview-student-select');
    if (stuSelect) {
      stuSelect.addEventListener('change', () => {
        state.previewStudentEmail = stuSelect.value;
        state.whatIfScores = {};
        syncVisibleRecords();
        renderDashboard();
      });
    }

    const stepStudent = (delta) => {
      if (!stuSelect || stuSelect.options.length === 0) return;
      const idx = stuSelect.selectedIndex;
      const next = (idx + delta + stuSelect.options.length) % stuSelect.options.length;
      state.previewStudentEmail = stuSelect.options[next].value;
      state.whatIfScores = {};
      syncVisibleRecords();
      renderDashboard();
    };

    const prevBtn = document.getElementById('sp-preview-prev');
    const nextBtn = document.getElementById('sp-preview-next');
    if (prevBtn) prevBtn.addEventListener('click', () => stepStudent(-1));
    if (nextBtn) nextBtn.addEventListener('click', () => stepStudent(1));
  }

  function bindDashboardEvents(activeRec) {
    const root = document.getElementById('sp-dashboard-view');
    if (!root) return;

    root.querySelectorAll('[data-select-record]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedRecordId = btn.getAttribute('data-select-record');
        state.whatIfScores = {};
        renderDashboard();
      });
    });

    root.querySelectorAll('[data-scope]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.cohortScope = btn.getAttribute('data-scope');
        renderDashboard();
      });
    });

    root.querySelectorAll('[data-view-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.activeViewTab = btn.getAttribute('data-view-tab');
        renderDashboard();
      });
    });

    const printBtn = document.getElementById('sp-print-btn');
    if (printBtn) printBtn.addEventListener('click', () => window.print());

    const resetBtn = document.getElementById('sp-reset-whatif');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        state.whatIfScores = {};
        renderDashboard();
      });
    }

    const sec = activeRec.published_sections;
    const config = sec.grading_config || { categories: [] };
    const scale = sec.grading_scale || [];

    root.querySelectorAll('[data-sim-sub]').forEach(slider => {
      slider.addEventListener('input', () => {
        const subId = slider.getAttribute('data-sim-sub');
        const maxScore = Number(slider.getAttribute('data-sim-max')) || 100;
        const val = Number(slider.value) || 0;
        state.whatIfScores[subId] = val;

        const valEl = document.getElementById(`sp-sim-val-${subId}`);
        if (valEl) valEl.textContent = `${val} / ${maxScore}`;

        const sim = computeSimulatedGrade(config, scale, activeRec.scores || {}, state.whatIfScores);
        const totalEl = document.getElementById('sp-sim-total');
        const gradeEl = document.getElementById('sp-sim-grade');
        if (totalEl) totalEl.textContent = `${sim.total.toFixed(2)}%`;
        if (gradeEl) {
          gradeEl.textContent = sim.grade;
          gradeEl.className = `px-3 py-1.5 rounded-xl text-base font-black font-mono border ${getGradeTone(sim.grade, sim.status)}`;
        }
        Object.entries(sim.catTotals).forEach(([catId, pct]) => {
          const cEl = document.getElementById(`sp-sim-cat-${catId}`);
          if (cEl) cEl.textContent = `${pct.toFixed(1)}%`;
        });
      });
    });
  }

  async function initAuthHandlers() {
    const sb = await getPortalSupabaseClient();

    const emailForm = document.getElementById('sp-otp-email-form');
    const verifyForm = document.getElementById('sp-otp-verify-form');
    const googleBtn = document.getElementById('sp-google-btn');
    const signOutBtn = document.getElementById('sp-signout-btn');

    if (emailForm) {
      emailForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = (document.getElementById('sp-student-email')?.value || '').trim().toLowerCase();
        if (!email || !email.includes('@')) return;
        const btn = document.getElementById('sp-send-otp-btn');
        if (btn) btn.disabled = true;
        try {
          const { error } = await sb.auth.signInWithOtp({
            email,
            options: {
              shouldCreateUser: true,
              emailRedirectTo: window.location.href.split('#')[0]
            }
          });
          if (error) throw error;
          state.otpEmail = email;
          verifyForm?.classList.remove('hidden');
          showAuthAlert(`We sent a 6-digit login code (and magic link) to ${email}. Enter the code below or click the link in your email.`, 'success');
        } catch (err) {
          showAuthAlert(err.message || 'Could not send login code.', 'error');
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    if (verifyForm) {
      verifyForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const token = (document.getElementById('sp-student-otp')?.value || '').trim();
        const email = state.otpEmail || (document.getElementById('sp-student-email')?.value || '').trim().toLowerCase();
        if (!email || !token) return;
        const btn = document.getElementById('sp-verify-otp-btn');
        if (btn) btn.disabled = true;
        try {
          const { error } = await sb.auth.verifyOtp({ email, token, type: 'email' });
          if (error) throw error;
          showAuthAlert('');
        } catch (err) {
          showAuthAlert(err.message || 'Invalid or expired code. Please try again.', 'error');
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    if (googleBtn) {
      googleBtn.addEventListener('click', async () => {
        try {
          const { error } = await sb.auth.signInWithOAuth({
            provider: 'google',
            options: {
              redirectTo: window.location.href.split('#')[0]
            }
          });
          if (error) throw error;
        } catch (err) {
          showAuthAlert(err.message || 'Google Sign-In is not enabled yet. Please use Email Login Code above.', 'error');
        }
      });
    }

    if (signOutBtn) {
      signOutBtn.addEventListener('click', async () => {
        await sb.auth.signOut();
        state.user = null;
        state.records = [];
        state.selectedRecordId = null;
        state.whatIfScores = {};
        showView('auth');
      });
    }

    sb.auth.onAuthStateChange((_event, session) => {
      state.user = session ? session.user : null;
      if (state.user) {
        loadStudentRecords();
      } else {
        showView('auth');
      }
    });

    const { data: { session } } = await sb.auth.getSession();
    state.user = session ? session.user : null;
    if (state.user) {
      await loadStudentRecords();
    } else {
      showView('auth');
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initAuthHandlers().catch(err => {
      console.error('[StudentPortal] Boot failed:', err);
      showView('auth');
      showAuthAlert(err.message || 'Unable to connect to Student Portal.', 'error');
    });
  });
})();

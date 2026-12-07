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
    otpEmail: ''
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
    if (p >= 50) return 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800';
    if (p >= 25) return 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800';
    return 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800';
  }

  function getScaleBarColor(pct) {
    const p = Number(pct);
    if (!Number.isFinite(p)) return '#94a3b8';
    if (p >= 75) return '#10b981';
    if (p >= 50) return '#0ea5e9';
    if (p >= 25) return '#f59e0b';
    return '#e11d48';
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

  // Theme management (follows system by default; two-state toggle syncs <meta name="color-scheme">)
  function getSystemPrefersDark() {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function applyTheme(storedScheme) {
    const meta = document.querySelector('meta[name="color-scheme"]');
    const isExplicit = storedScheme === 'dark' || storedScheme === 'light';
    const isDark = isExplicit ? storedScheme === 'dark' : getSystemPrefersDark();

    if (meta) {
      meta.content = isExplicit ? storedScheme : 'light dark';
    }
    document.documentElement.classList.toggle('dark', isDark);

    const sun = document.getElementById('sp-theme-icon-sun');
    const moon = document.getElementById('sp-theme-icon-moon');
    if (sun && moon) {
      sun.classList.toggle('hidden', !isDark);
      moon.classList.toggle('hidden', isDark);
    }
  }

  function initTheme() {
    let saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (_) {}
    applyTheme(saved === 'dark' || saved === 'light' ? saved : null);

    const btn = document.getElementById('sp-theme-toggle');
    if (btn) {
      btn.addEventListener('click', () => {
        const currentlyDark = document.documentElement.classList.contains('dark');
        const target = currentlyDark ? 'light' : 'dark';
        const sysScheme = getSystemPrefersDark() ? 'dark' : 'light';
        if (target === sysScheme) {
          try { localStorage.removeItem(THEME_KEY); } catch (_) {}
          applyTheme(null);
        } else {
          try { localStorage.setItem(THEME_KEY, target); } catch (_) {}
          applyTheme(target);
        }
      });
    }

    window.addEventListener('storage', (e) => {
      if (e.key === THEME_KEY) {
        applyTheme(e.newValue === 'dark' || e.newValue === 'light' ? e.newValue : null);
      }
    });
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
      return '<span class="text-xs text-[var(--sp-muted)]">—</span>';
    }
    const tone = getPercentileTone(rankObj.percentile);
    const rankStr = privacy.showExactRank ? ` &bull; #${rankObj.rank}/${rankObj.total}` : '';
    return `
      <span class="sp-rank-pill ${tone}" title="Scored higher than or equal to ${rankObj.percentile}% of the cohort">
        <span>${formatOrdinal(rankObj.percentile)} %ile</span>
        <span class="opacity-75 font-semibold">Top ${rankObj.topPct}%${rankStr}</span>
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
      <article class="sp-card p-5 sm:p-6 space-y-4 sp-animate-in sp-stagger-2">
        <div class="flex items-start sm:items-center justify-between gap-3 flex-wrap">
          <div>
            <h2 class="text-xs font-extrabold uppercase tracking-[0.08em] text-[var(--sp-muted)]">Cohort Distribution</h2>
            <p class="text-xs text-[var(--sp-muted)] mt-0.5">Where your weighted score sits across the anonymized class spread</p>
          </div>
          <div class="flex items-center gap-2 text-[11px] font-mono sp-tabular flex-wrap">
            <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--sp-surface-muted)] text-[var(--sp-text-secondary)]">
              <span class="w-1.5 h-1.5 rounded-full bg-[var(--sp-accent)]"></span>
              You <strong class="text-[var(--sp-text)]">${Number(studentScore).toFixed(1)}%</strong>
            </span>
            <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--sp-surface-muted)] text-[var(--sp-muted)]">
              Med <strong class="text-[var(--sp-text)]">${stats.median.toFixed(1)}%</strong>
            </span>
            <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--sp-surface-muted)] text-[var(--sp-muted)]">
              Avg <strong class="text-[var(--sp-text)]">${stats.mean.toFixed(1)}%</strong>
            </span>
          </div>
        </div>
        <div class="pt-3 pb-1 px-1">
          <div class="sp-dist-track">
            <div class="sp-dist-iqr" style="left:${p25Left.toFixed(1)}%; width:${Math.max(2, p75Left - p25Left).toFixed(1)}%;" title="Middle 50% of class (${stats.p25.toFixed(1)}% – ${stats.p75.toFixed(1)}%)"></div>
            <div class="sp-dist-median" style="left:${medLeft.toFixed(1)}%;" title="Class Median: ${stats.median.toFixed(1)}%"></div>
            <div class="sp-dist-you" style="left:${youLeft.toFixed(1)}%;" title="Your Score: ${Number(studentScore).toFixed(2)}%"></div>
          </div>
          <div class="grid grid-cols-5 text-[10px] font-mono sp-tabular text-[var(--sp-muted)] mt-2.5">
            <span class="text-left">Min ${min.toFixed(1)}%</span>
            <span class="text-center">Q1 ${stats.p25.toFixed(1)}%</span>
            <span class="text-center font-semibold text-[var(--sp-text-secondary)]">Med ${stats.median.toFixed(1)}%</span>
            <span class="text-center">Q3 ${stats.p75.toFixed(1)}%</span>
            <span class="text-right">Max ${max.toFixed(1)}%</span>
          </div>
        </div>
      </article>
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
      <div class="sp-card p-4 space-y-3 no-print" style="background: var(--sp-accent-soft); border-color: var(--sp-accent-border);">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2">
            <span class="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider text-white" style="background: var(--sp-accent);">Instructor Preview</span>
            <span class="text-xs font-bold text-[var(--sp-text)]">Viewing as student (${students.length} published)</span>
          </div>
          <button type="button" id="sp-toggle-pass-btn" class="sp-btn-ghost text-[11px]">
            ${state.showPasswordForm ? 'Hide Password Setup' : 'Set Local Publish Password'}
          </button>
        </div>

        ${state.showPasswordForm ? `
          <form id="sp-set-password-form" class="p-3.5 rounded-xl bg-[var(--sp-surface)] border border-[var(--sp-border)] space-y-2.5">
            <div class="text-[11px] text-[var(--sp-muted)]">
              Set a password for <strong class="text-[var(--sp-text)]">${escapeHtml(state.user?.email || '')}</strong> so you can sign in and publish directly from your local <code class="font-mono">file:///index.html</code> without Google redirects.
            </div>
            <div class="flex flex-col sm:flex-row gap-2">
              <input id="sp-new-faculty-password" type="password" minlength="6" required placeholder="New password (min 6 characters)" class="sp-input !py-2 !text-xs flex-1">
              <button type="submit" class="sp-btn-primary !py-2 !px-4 !text-xs shrink-0">Save Password</button>
            </div>
            ${state.passwordMsg ? `<div class="text-[11px] font-bold ${passMsgClass}">${escapeHtml(state.passwordMsg)}</div>` : ''}
          </form>
        ` : ''}

        ${students.length > 0 ? `
          <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <select id="sp-preview-section-select" class="px-3 py-2 text-xs font-bold rounded-xl border border-[var(--sp-border-strong)] bg-[var(--sp-surface)] text-[var(--sp-text)]">
              <option value="all" ${state.previewSectionKey === 'all' ? 'selected' : ''}>All Published Sections (${sectionKeys.length})</option>
              ${sectionKeys.map(k => `<option value="${escapeHtml(k)}" ${state.previewSectionKey === k ? 'selected' : ''}>${escapeHtml(k)}</option>`).join('')}
            </select>
            <select id="sp-preview-student-select" class="flex-1 px-3 py-2 text-xs font-bold rounded-xl border border-[var(--sp-border-strong)] bg-[var(--sp-surface)] text-[var(--sp-text)]">
              ${students.map(s => `
                <option value="${escapeHtml(s.student_email)}" ${state.previewStudentEmail === s.student_email ? 'selected' : ''}>
                  ${escapeHtml(s.last_name)}, ${escapeHtml(s.first_name)} (${escapeHtml(s.student_id_number)}) — ${escapeHtml(s.official_grade)} (${Number(s.weighted_total).toFixed(1)}%)
                </option>
              `).join('')}
            </select>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" id="sp-preview-prev" class="sp-btn-ghost flex-1 sm:flex-none">◀ Prev</button>
              <button type="button" id="sp-preview-next" class="sp-btn-ghost flex-1 sm:flex-none">Next ▶</button>
            </div>
          </div>
        ` : `
          <div class="text-xs text-[var(--sp-text-secondary)]">
            No sections have been published yet. Click <strong>Set Local Publish Password</strong> above, then publish your sections from <code class="font-mono">index.html</code> &rarr; <strong>Class Record &amp; Roster &rarr; More Actions &rarr; Publish to Student Portal</strong>.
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
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 no-print sp-animate-in">
        ${state.records.map(rec => {
          const s = rec.published_sections;
          const isAct = rec.id === activeRec.id;
          return `
            <button type="button" data-select-record="${escapeHtml(rec.id)}" data-active="${isAct}" class="sp-subject-pill sp-card p-4 text-left flex items-center justify-between gap-3 cursor-pointer">
              <div class="min-w-0">
                <div class="text-xs font-extrabold text-[var(--sp-text)] truncate">${escapeHtml(s.course_code)} <span class="font-semibold text-[var(--sp-muted)]">&bull; ${escapeHtml(s.section_name)}</span></div>
                <div class="text-[11px] text-[var(--sp-muted)] truncate mt-0.5">${escapeHtml(s.course_title)}</div>
              </div>
              <div class="text-right shrink-0">
                <div class="text-sm font-extrabold font-mono sp-tabular text-[var(--sp-text)]">${escapeHtml(rec.official_grade)}</div>
                <div class="text-[10px] font-mono sp-tabular text-[var(--sp-muted)]">${Number(rec.weighted_total).toFixed(1)}%</div>
              </div>
            </button>
          `;
        }).join('')}
      </div>
    ` : '';

    // Category breakdown & itemized activities (Container-Query Responsive Tables)
    const config = sec.grading_config || { categories: [] };
    const rankings = activeRec.activity_rankings || { categories: {}, activities: {} };
    const catStatsMap = (scope === 'subject' && sec.subject_stats ? sec.subject_stats.categories : (sec.section_stats ? sec.section_stats.categories : {})) || {};
    const actStatsMap = (scope === 'subject' && sec.subject_stats ? sec.subject_stats.activities : (sec.section_stats ? sec.section_stats.activities : {})) || {};
    const standingLabel = scope === 'subject' ? 'Standing (All Sections)' : 'Standing (Section)';

    const categoriesHtml = (config.categories || []).map((cat, idx) => {
      const catRec = rankings.categories ? rankings.categories[cat.id] : null;
      const catPct = catRec ? Number(catRec.pct) : (Number(activeRec.category_totals?.[cat.id]) || 0);
      const catRank = catRec ? catRec[scope] : null;
      const catAvg = catStatsMap[cat.id] ? Number(catStatsMap[cat.id].mean) : null;
      const catBarWidth = Math.max(0, Math.min(100, catPct));
      const catHeadingId = `sp-cat-heading-${escapeHtml(cat.id || idx)}`;

      const rowsHtml = (cat.subActivities || []).map(sub => {
        const actRec = rankings.activities ? rankings.activities[sub.id] : null;
        const maxScore = actRec ? actRec.maxScore : (sub.maxScore || 100);
        const rawScore = actRec ? actRec.score : (Number(activeRec.scores?.[sub.id]) || 0);
        const pct = actRec ? actRec.pct : (maxScore > 0 ? Math.round((rawScore / maxScore) * 1000) / 10 : 0);
        const pctClamped = Math.max(0, Math.min(100, pct));
        const actRank = actRec ? actRec[scope] : null;
        const st = actStatsMap[sub.id];
        const avgDisplay = st
          ? (scope === 'subject' ? `${Number(st.mean).toFixed(1)}%` : `${Number(st.mean).toFixed(1)}/${maxScore} (${Number(st.meanPct).toFixed(0)}%)`)
          : '—';

        const pctTone = getPercentileTone(pct);
        const barColor = getScaleBarColor(pct);

        return `
          <tr>
            <th scope="row" class="text-[13px] text-[var(--sp-text)]">
              <span class="font-bold">${escapeHtml(sub.name)}</span>
              <span class="text-[11px] font-medium text-[var(--sp-muted)] ml-1.5">${sub.weight}% of ${escapeHtml(cat.name)}</span>
            </th>
            <td data-col="score" class="text-xs font-mono sp-tabular text-right whitespace-nowrap">
              <div class="inline-flex items-center justify-end gap-2">
                <span class="sp-mini-bar" aria-hidden="true"><span class="sp-mini-bar-fill" style="width:${pctClamped.toFixed(0)}%; background-color:${barColor};"></span></span>
                <span class="font-bold text-[var(--sp-text)]">${rawScore} <span class="text-[var(--sp-muted)] font-normal">/ ${maxScore}</span></span>
                <span class="text-[11px] font-bold px-1.5 py-0.5 rounded-md border ${pctTone}">${pct.toFixed(1)}%</span>
              </div>
            </td>
            ${privacy.showClassAvg ? `<td data-col="avg" class="text-xs font-mono sp-tabular text-[var(--sp-muted)] text-right whitespace-nowrap">${avgDisplay}</td>` : ''}
            <td data-col="standing" class="text-right whitespace-nowrap">
              ${renderRankBadge(actRank, privacy)}
            </td>
          </tr>
        `;
      }).join('');

      return `
        <article class="sp-card sp-cat-card sp-animate-in" style="animation-delay:${Math.min(260, 80 + idx * 55)}ms;">
          <header class="sp-cat-header flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div class="min-w-0 space-y-2 flex-1">
              <div class="flex items-center gap-2 flex-wrap">
                <h3 id="${catHeadingId}" class="text-base font-extrabold tracking-tight text-[var(--sp-text)]">${escapeHtml(cat.name)}</h3>
                <span class="text-[11px] font-bold px-2.5 py-0.5 rounded-full font-mono sp-tabular" style="background: var(--sp-accent-soft); color: var(--sp-accent); border: 1px solid var(--sp-accent-border);">${cat.weight}% weight</span>
              </div>
              <div class="flex items-center gap-3 flex-wrap">
                <div class="sp-progress-track w-32 sm:w-44 shrink-0">
                  <div class="sp-progress-fill" style="width:${catBarWidth.toFixed(1)}%"></div>
                </div>
                <div class="flex items-center gap-2.5 text-xs font-mono sp-tabular">
                  <span class="font-extrabold text-[var(--sp-text)]">${catPct.toFixed(1)}%</span>
                  ${privacy.showClassAvg && catAvg !== null ? `<span class="text-[11px] text-[var(--sp-muted)]">Avg ${catAvg.toFixed(1)}%</span>` : ''}
                </div>
              </div>
            </div>
            <div class="shrink-0 self-start sm:self-center">
              ${renderRankBadge(catRank, privacy)}
            </div>
          </header>
          <div tabindex="0" role="region" aria-labelledby="${catHeadingId}" class="sp-table-wrapper">
            <table class="sp-score-table" style="--label-standing: '${escapeHtml(standingLabel)}';">
              <thead>
                <tr>
                  <th scope="col">Activity / Exam</th>
                  <th scope="col" class="text-right">Your Score</th>
                  ${privacy.showClassAvg ? '<th scope="col" class="text-right">Class Avg</th>' : ''}
                  <th scope="col" class="text-right">${escapeHtml(standingLabel)}</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml}
              </tbody>
            </table>
          </div>
        </article>
      `;
    }).join('');

    const deltaIcon = avgDelta >= 0
      ? '<svg class="w-3.5 h-3.5 inline-block" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 10l7-7m0 0l7 7m-7-7v18"/></svg>'
      : '<svg class="w-3.5 h-3.5 inline-block" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M19 14l-7 7m0 0l-7-7m7 7V3"/></svg>';

    root.innerHTML = `
      ${instructorBarHtml}

      <!-- Editorial Student Identity Hero -->
      <div class="flex flex-col sm:flex-row sm:items-end justify-between gap-4 sp-animate-in">
        <div class="space-y-1.5">
          <div class="flex items-center gap-2.5 flex-wrap">
            <h1 class="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[var(--sp-text)] leading-none">
              ${escapeHtml(activeRec.first_name)} ${escapeHtml(activeRec.last_name)}
            </h1>
            <span class="px-2.5 py-1 rounded-lg text-[11px] font-mono font-semibold sp-tabular bg-[var(--sp-surface)] border border-[var(--sp-border)] text-[var(--sp-text-secondary)]">
              ${escapeHtml(activeRec.student_id_number)}
            </span>
          </div>
          <p class="text-xs sm:text-[13px] text-[var(--sp-muted)] font-medium">
            <span class="font-bold text-[var(--sp-text-secondary)]">${escapeHtml(sec.course_code)}</span> &mdash; ${escapeHtml(sec.course_title)}
            <span class="mx-1.5 opacity-40">&bull;</span>
            Section <strong class="text-[var(--sp-text)]">${escapeHtml(sec.section_name)}</strong>
          </p>
        </div>

        <div class="flex items-center gap-2 flex-wrap no-print">
          ${hasSubjectScope ? `
            <div class="sp-segmented" role="group" aria-label="Cohort Scope">
              <button type="button" data-scope="section" data-active="${scope === 'section'}" class="sp-segmented-btn">
                My Section
              </button>
              <button type="button" data-scope="subject" data-active="${scope === 'subject'}" class="sp-segmented-btn">
                All ${escapeHtml(sec.course_code)} (${sec.subject_stats.sectionCount} Sec)
              </button>
            </div>
          ` : ''}
        </div>
      </div>

      ${subjectSwitcherHtml}

      <!-- Executive Bento KPI Grid -->
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 sp-animate-in sp-stagger-1">
        <article class="sp-card sp-kpi-card">
          <div class="sp-kpi-label">Weighted Score</div>
          <div class="font-display text-3xl font-bold sp-tabular text-[var(--sp-text)] tracking-tight">${weightedNum.toFixed(2)}<span class="text-lg font-sans font-semibold text-[var(--sp-muted)]">%</span></div>
          ${privacy.showClassAvg && overallStats
            ? `<div class="inline-flex items-center gap-1 text-[11px] font-bold ${deltaClass}">${deltaIcon}<span>${deltaStr}</span></div>`
            : '<div class="text-[11px] text-[var(--sp-muted)]">Current standing</div>'}
        </article>

        <article class="sp-card sp-kpi-card sp-kpi-hero">
          <div class="sp-kpi-label">Official Grade</div>
          <div class="flex items-center gap-2.5 flex-wrap">
            <span class="font-display text-3xl font-bold sp-tabular text-[var(--sp-text)] tracking-tight">${escapeHtml(activeRec.official_grade)}</span>
            <span class="text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${gradeTone}">${escapeHtml(activeRec.grade_status)}</span>
          </div>
          <div class="text-[11px] text-[var(--sp-muted)]">${activeRec.status_override ? `Status: ${escapeHtml(activeRec.status_override)}` : 'Based on course scale'}</div>
        </article>

        <article class="sp-card sp-kpi-card">
          <div class="sp-kpi-label">${scope === 'subject' ? 'Subject Percentile' : 'Section Percentile'}</div>
          ${overallRank && privacy.showPercentile ? `
            <div class="font-display text-3xl font-bold sp-tabular tracking-tight" style="color: var(--sp-accent);">${formatOrdinal(overallRank.percentile)}</div>
            <div class="text-[11px] font-semibold text-[var(--sp-text-secondary)] sp-tabular">
              Top ${overallRank.topPct}%${privacy.showExactRank ? ` &bull; Rank #${overallRank.rank}/${overallRank.total}` : ''}
            </div>
          ` : `
            <div class="font-display text-2xl font-bold text-[var(--sp-muted)]">—</div>
            <div class="text-[11px] text-[var(--sp-muted)]">Hidden or small cohort</div>
          `}
        </article>

        <article class="sp-card sp-kpi-card">
          <div class="sp-kpi-label">Last Published</div>
          <div class="text-sm font-extrabold text-[var(--sp-text)] leading-snug">${escapeHtml(publishedDate)}</div>
          <div class="inline-flex items-center gap-1.5 text-[11px] text-[var(--sp-muted)]">
            <span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
            <span>Verified instructor release</span>
          </div>
        </article>
      </div>

      ${privacy.showClassAvg ? renderDistributionBar(weightedNum, overallStats) : ''}

      <!-- Breakdown Section Header -->
      <div class="flex items-center justify-between gap-3 flex-wrap pt-1 no-print sp-animate-in sp-stagger-3">
        <h2 class="text-xs font-extrabold uppercase tracking-[0.08em] text-[var(--sp-muted)]">Scores &amp; Percentiles</h2>
        <button type="button" id="sp-print-btn" class="sp-btn-ghost inline-flex items-center gap-1.5">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z"/></svg>
          <span>Print Summary</span>
        </button>
      </div>

      <div class="space-y-4">${categoriesHtml}</div>
    `;

    bindInstructorPreviewEvents();
    bindDashboardEvents();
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
        syncVisibleRecords();
        renderDashboard();
      });
    }

    const stuSelect = document.getElementById('sp-preview-student-select');
    if (stuSelect) {
      stuSelect.addEventListener('change', () => {
        state.previewStudentEmail = stuSelect.value;
        syncVisibleRecords();
        renderDashboard();
      });
    }

    const stepStudent = (delta) => {
      if (!stuSelect || stuSelect.options.length === 0) return;
      const idx = stuSelect.selectedIndex;
      const next = (idx + delta + stuSelect.options.length) % stuSelect.options.length;
      state.previewStudentEmail = stuSelect.options[next].value;
      syncVisibleRecords();
      renderDashboard();
    };

    const prevBtn = document.getElementById('sp-preview-prev');
    const nextBtn = document.getElementById('sp-preview-next');
    if (prevBtn) prevBtn.addEventListener('click', () => stepStudent(-1));
    if (nextBtn) nextBtn.addEventListener('click', () => stepStudent(1));
  }

  function bindDashboardEvents() {
    const root = document.getElementById('sp-dashboard-view');
    if (!root) return;

    root.querySelectorAll('[data-select-record]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedRecordId = btn.getAttribute('data-select-record');
        renderDashboard();
      });
    });

    root.querySelectorAll('[data-scope]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.cohortScope = btn.getAttribute('data-scope');
        renderDashboard();
      });
    });

    const printBtn = document.getElementById('sp-print-btn');
    if (printBtn) printBtn.addEventListener('click', () => window.print());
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

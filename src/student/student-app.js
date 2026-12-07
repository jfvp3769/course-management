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
    document.getElementById('sp-ask-prof-btn')?.classList.toggle('hidden', viewName !== 'dashboard');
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
            <p class="text-xs text-[var(--sp-muted)] mt-0.5">Where your accumulated score sits across the anonymized class spread</p>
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
        <div class="pt-1 pb-1 px-1" data-dist-chart>
          <div class="sp-dist-axis sp-dist-axis-top text-[10px] font-bold uppercase tracking-wider text-[var(--sp-muted)] mb-2" aria-hidden="true">
            <span class="sp-dist-label" data-dist-idx="0" data-dist-pos="0" style="left:0%;">Min</span>
            <span class="sp-dist-label" data-dist-idx="1" data-dist-pos="${p25Left.toFixed(2)}" style="left:${p25Left.toFixed(2)}%;">Q1</span>
            <span class="sp-dist-label text-[var(--sp-text)]" data-dist-idx="2" data-dist-pos="${medLeft.toFixed(2)}" style="left:${medLeft.toFixed(2)}%;">Med</span>
            <span class="sp-dist-label" data-dist-idx="3" data-dist-pos="${p75Left.toFixed(2)}" style="left:${p75Left.toFixed(2)}%;">Q3</span>
            <span class="sp-dist-label" data-dist-idx="4" data-dist-pos="100" style="left:100%;">Max</span>
          </div>
          <div class="sp-dist-track">
            <div class="sp-dist-iqr" style="left:${p25Left.toFixed(2)}%; width:${Math.max(2, p75Left - p25Left).toFixed(2)}%;" title="Middle 50% of class (${stats.p25.toFixed(1)}% – ${stats.p75.toFixed(1)}%)"></div>
            <div class="sp-dist-tick sp-dist-tick-end" style="left:0%;" title="Minimum: ${min.toFixed(1)}%"></div>
            <div class="sp-dist-tick sp-dist-tick-q" style="left:${p25Left.toFixed(2)}%;" title="Q1 (25th %ile): ${stats.p25.toFixed(1)}%"></div>
            <div class="sp-dist-median" style="left:${medLeft.toFixed(2)}%;" title="Class Median: ${stats.median.toFixed(1)}%"></div>
            <div class="sp-dist-tick sp-dist-tick-q" style="left:${p75Left.toFixed(2)}%;" title="Q3 (75th %ile): ${stats.p75.toFixed(1)}%"></div>
            <div class="sp-dist-tick sp-dist-tick-end" style="left:100%;" title="Maximum: ${max.toFixed(1)}%"></div>
            <div class="sp-dist-you" style="left:${youLeft.toFixed(2)}%;" title="Your Score: ${Number(studentScore).toFixed(2)}%"></div>
          </div>
          <div class="sp-dist-axis sp-dist-axis-bottom text-[10px] sm:text-[11px] font-mono font-semibold sp-tabular text-[var(--sp-text-secondary)] mt-2">
            <span class="sp-dist-label" data-dist-idx="0" data-dist-pos="0" style="left:0%;"><span class="sr-only">Min </span>${min.toFixed(1)}%</span>
            <span class="sp-dist-label" data-dist-idx="1" data-dist-pos="${p25Left.toFixed(2)}" style="left:${p25Left.toFixed(2)}%;"><span class="sr-only">Q1 </span>${stats.p25.toFixed(1)}%</span>
            <span class="sp-dist-label font-extrabold text-[var(--sp-text)]" data-dist-idx="2" data-dist-pos="${medLeft.toFixed(2)}" style="left:${medLeft.toFixed(2)}%;"><span class="sr-only">Median </span>${stats.median.toFixed(1)}%</span>
            <span class="sp-dist-label" data-dist-idx="3" data-dist-pos="${p75Left.toFixed(2)}" style="left:${p75Left.toFixed(2)}%;"><span class="sr-only">Q3 </span>${stats.p75.toFixed(1)}%</span>
            <span class="sp-dist-label" data-dist-idx="4" data-dist-pos="100" style="left:100%;"><span class="sr-only">Max </span>${max.toFixed(1)}%</span>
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
          ${!state.isInstructor ? `
            <div class="pt-2">
              <button type="button" data-open-ask-prof class="sp-btn-ask-prof inline-flex items-center gap-1.5">
                <svg class="w-3.5 h-3.5" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
                <span>Message Your Professor</span>
              </button>
            </div>
          ` : ''}
        </div>
      `;
      bindInstructorPreviewEvents();
      root.querySelectorAll('[data-open-ask-prof]').forEach(btn => {
        btn.addEventListener('click', () => openAskProfDialog());
      });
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
    const publishedAt = new Date(activeRec.published_at);
    const publishedShortDate = publishedAt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    const publishedYear = publishedAt.getFullYear();
    const publishedTime = publishedAt.toLocaleTimeString(undefined, { timeStyle: 'short' });

    // Multi-subject selector bar
    const subjectSwitcherHtml = state.records.length > 1 ? `
      <section class="sp-subject-switcher no-print sp-animate-in" aria-label="Switch Subject">
        <div class="flex items-center justify-between gap-2 mb-2 px-0.5">
          <div class="flex items-center gap-2">
            <span class="text-[11px] font-extrabold uppercase tracking-[0.08em] text-[var(--sp-muted)]">Your Subjects</span>
            <span class="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold bg-[var(--sp-surface-muted)] text-[var(--sp-text-secondary)] border border-[var(--sp-border)]">${state.records.length}</span>
          </div>
          <span class="text-[11px] text-[var(--sp-muted)]">Click a subject to switch</span>
        </div>
        <div class="sp-subject-tray grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          ${state.records.map(rec => {
            const s = rec.published_sections;
            const isAct = rec.id === activeRec.id;
            return `
              <button type="button" data-select-record="${escapeHtml(rec.id)}" data-active="${isAct}" aria-pressed="${isAct}" class="sp-subject-pill text-left flex items-center justify-between gap-3 cursor-pointer">
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="text-xs font-extrabold text-[var(--sp-text)] truncate">${escapeHtml(s.course_code)}</span>
                    <span class="text-[11px] font-semibold text-[var(--sp-muted)] truncate">&bull; ${escapeHtml(s.section_name)}</span>
                  </div>
                  <div class="text-[11px] text-[var(--sp-muted)] truncate mt-0.5">${escapeHtml(s.course_title)}</div>
                  <div class="mt-2 flex items-center gap-1.5">
                    ${isAct ? `
                      <span class="sp-subject-status sp-subject-status-active">
                        <svg aria-hidden="true" class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"/></svg>
                        <span>Viewing</span>
                      </span>
                    ` : `
                      <span class="sp-subject-status sp-subject-status-idle">
                        <span>Switch</span>
                        <svg aria-hidden="true" class="w-3 h-3 sp-subject-chevron" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M9 5l7 7-7 7"/></svg>
                      </span>
                    `}
                  </div>
                </div>
                <div class="text-right shrink-0 pl-2 border-l border-[var(--sp-border)]">
                  <div class="text-sm font-extrabold font-mono sp-tabular text-[var(--sp-text)]">${escapeHtml(rec.official_grade)}</div>
                  <div class="text-[10px] font-mono sp-tabular text-[var(--sp-muted)]">${Number(rec.weighted_total).toFixed(1)}%</div>
                </div>
              </button>
            `;
          }).join('')}
        </div>
      </section>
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
        <details open class="sp-card sp-cat-card sp-animate-in" style="animation-delay:${Math.min(260, 80 + idx * 55)}ms;">
          <summary class="sp-cat-header">
            <div class="sp-cat-header-top">
              <div class="sp-cat-title-group">
                <span class="sp-cat-chevron" aria-hidden="true">
                  <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.25" d="M19 9l-7 7-7-7"/></svg>
                </span>
                <span id="${catHeadingId}" class="text-[15px] sm:text-base font-extrabold tracking-tight text-[var(--sp-text)] truncate">${escapeHtml(cat.name)}</span>
                <span class="sp-cat-weight-pill font-mono sp-tabular">${cat.weight}% weight</span>
              </div>
              <span class="text-sm sm:text-base font-extrabold font-mono sp-tabular text-[var(--sp-text)] shrink-0">${catPct.toFixed(1)}%</span>
            </div>
            <div class="sp-cat-header-meta">
              <div class="flex items-center gap-2 min-w-0 flex-1">
                <div class="sp-progress-track sp-cat-progress-track">
                  <div class="sp-progress-fill" style="width:${catBarWidth.toFixed(1)}%"></div>
                </div>
                ${privacy.showClassAvg && catAvg !== null ? `<span class="text-[11px] font-mono sp-tabular text-[var(--sp-muted)] whitespace-nowrap">Avg ${catAvg.toFixed(1)}%</span>` : ''}
              </div>
              <div class="shrink-0">
                ${renderRankBadge(catRank, privacy)}
              </div>
            </div>
          </summary>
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
        </details>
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
              <button type="button" data-scope="section" data-active="${scope === 'section'}" aria-pressed="${scope === 'section'}" class="sp-segmented-btn">
                My Section
              </button>
              <button type="button" data-scope="subject" data-active="${scope === 'subject'}" aria-pressed="${scope === 'subject'}" class="sp-segmented-btn">
                All ${escapeHtml(sec.course_code)} (${sec.subject_stats.sectionCount} Sec)
              </button>
            </div>
          ` : `
            <div class="sp-segmented sp-segmented-disabled" role="group" aria-label="Cohort Scope">
              <button type="button" class="sp-segmented-btn sp-segmented-static" disabled title="Only one section is published for this subject">
                Single Section
              </button>
            </div>
          `}
        </div>
      </div>

      ${subjectSwitcherHtml}

      <!-- Executive Bento KPI Grid -->
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 sp-animate-in sp-stagger-1">
        <article class="sp-card sp-kpi-card">
          <div class="sp-kpi-label">Accumulated Score</div>
          <div class="sp-kpi-value">${weightedNum.toFixed(2)}<span class="sp-kpi-unit">%</span></div>
          ${privacy.showClassAvg && overallStats
            ? `<div class="sp-kpi-sub inline-flex items-center gap-1 font-bold ${deltaClass}">${deltaIcon}<span>${deltaStr}</span></div>`
            : '<div class="sp-kpi-sub">Current standing</div>'}
        </article>

        <article class="sp-card sp-kpi-card sp-kpi-hero">
          <div class="sp-kpi-label">Tentative Grade</div>
          <div class="flex items-center gap-2 flex-wrap">
            <span class="sp-kpi-value">${escapeHtml(activeRec.official_grade)}</span>
            <span class="text-[11px] leading-tight font-bold px-2.5 py-0.5 rounded-full border ${gradeTone}">${escapeHtml(activeRec.grade_status)}</span>
          </div>
          <div class="sp-kpi-sub">${activeRec.status_override ? `Status: ${escapeHtml(activeRec.status_override)}` : 'Not yet final'}</div>
        </article>

        <article class="sp-card sp-kpi-card">
          <div class="sp-kpi-label">${scope === 'subject' ? 'Subject Percentile' : 'Section Percentile'}</div>
          ${overallRank && privacy.showPercentile ? `
            <div class="sp-kpi-value" style="color: var(--sp-accent);">${formatOrdinal(overallRank.percentile)}</div>
            <div class="sp-kpi-sub font-semibold text-[var(--sp-text-secondary)] sp-tabular">
              Top ${overallRank.topPct}%${privacy.showExactRank ? ` &bull; Rank #${overallRank.rank}/${overallRank.total}` : ''}
            </div>
          ` : `
            <div class="sp-kpi-value text-[var(--sp-muted)]">—</div>
            <div class="sp-kpi-sub">Hidden or small cohort</div>
          `}
        </article>

        <article class="sp-card sp-kpi-card">
          <div class="sp-kpi-label">Last Published</div>
          <div class="flex items-baseline gap-x-1.5 gap-y-0.5 flex-wrap">
            <span class="sp-kpi-value whitespace-nowrap">${escapeHtml(publishedShortDate)}</span>
            <span class="sp-kpi-meta whitespace-nowrap">${publishedYear} &middot; ${escapeHtml(publishedTime)}</span>
          </div>
          <div class="sp-kpi-sub inline-flex items-center gap-1.5">
            <span class="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0"></span>
            <span>Verified instructor release</span>
          </div>
        </article>
      </div>

      ${privacy.showClassAvg ? renderDistributionBar(weightedNum, overallStats) : ''}

      <!-- Breakdown Section Header -->
      <div class="flex items-center justify-between gap-3 flex-wrap pt-1 no-print sp-animate-in sp-stagger-3">
        <h2 class="text-xs font-extrabold uppercase tracking-[0.08em] text-[var(--sp-muted)]">Scores &amp; Percentiles</h2>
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

    root.querySelectorAll('[data-open-ask-prof]').forEach(btn => {
      btn.addEventListener('click', () => openAskProfDialog());
    });

    bindCategoryAccordionFallback(root);

    if (state.distResizeObserver) {
      state.distResizeObserver.disconnect();
      state.distResizeObserver = null;
    }

    const distChart = root.querySelector('[data-dist-chart]');
    if (distChart) {
      const runLayout = () => layoutDistributionLabels(distChart);
      runLayout();
      requestAnimationFrame(runLayout);
      if (typeof ResizeObserver === 'function') {
        state.distResizeObserver = new ResizeObserver(runLayout);
        state.distResizeObserver.observe(distChart);
      }
    }
  }

  function bindCategoryAccordionFallback(root) {
    const supportsNative = typeof CSS !== 'undefined'
      && typeof CSS.supports === 'function'
      && CSS.supports('interpolate-size', 'allow-keywords')
      && CSS.supports('selector(::details-content)');
    if (supportsNative) return;

    const prefersReduced = () => typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    root.querySelectorAll('details.sp-cat-card').forEach(details => {
      const summary = details.querySelector(':scope > summary.sp-cat-header');
      const content = details.querySelector(':scope > .sp-table-wrapper');
      if (!summary || !content || typeof content.animate !== 'function') return;

      let activeAnim = null;
      let isClosing = false;

      summary.addEventListener('click', (e) => {
        if (prefersReduced()) return;
        e.preventDefault();

        const currentHeight = content.getBoundingClientRect().height;
        if (activeAnim) {
          activeAnim.cancel();
          activeAnim = null;
        }

        if (details.open && !isClosing) {
          isClosing = true;
          details.classList.add('is-closing');
          content.style.overflow = 'hidden';
          activeAnim = content.animate([
            { height: `${currentHeight}px`, opacity: 1, transform: 'translateY(0)' },
            { height: '0px', opacity: 0, transform: 'translateY(-10px)' }
          ], { duration: 300, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
          activeAnim.onfinish = () => {
            details.open = false;
            details.classList.remove('is-closing');
            content.style.overflow = '';
            isClosing = false;
            activeAnim = null;
          };
          activeAnim.oncancel = () => {
            details.classList.remove('is-closing');
            content.style.overflow = '';
            isClosing = false;
          };
        } else {
          isClosing = false;
          details.classList.remove('is-closing');
          const startHeight = details.open ? currentHeight : 0;
          details.open = true;
          const targetHeight = content.scrollHeight;
          content.style.overflow = 'hidden';
          activeAnim = content.animate([
            { height: `${startHeight}px`, opacity: startHeight > 0 ? 0.5 : 0, transform: 'translateY(-10px)' },
            { height: `${targetHeight}px`, opacity: 1, transform: 'translateY(0)' }
          ], { duration: 300, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
          activeAnim.onfinish = () => {
            content.style.overflow = '';
            activeAnim = null;
          };
          activeAnim.oncancel = () => {
            content.style.overflow = '';
          };
        }
      });
    });
  }

  function layoutDistributionLabels(chartEl) {
    if (!chartEl) return;
    const track = chartEl.querySelector('.sp-dist-track');
    const topLabels = [...chartEl.querySelectorAll('.sp-dist-axis-top .sp-dist-label')];
    const botLabels = [...chartEl.querySelectorAll('.sp-dist-axis-bottom .sp-dist-label')];
    if (!track || topLabels.length !== 5 || botLabels.length !== 5) return;

    const width = track.clientWidth;
    if (width <= 0) return;

    const gap = width < 380 ? 4 : 6;
    const items = topLabels.map((topEl, i) => {
      const botEl = botLabels[i];
      const posPct = Number(topEl.getAttribute('data-dist-pos')) || 0;
      const w = Math.max(topEl.offsetWidth, botEl.offsetWidth, 16);
      const tickX = (posPct / 100) * width;
      let x = i === 0 ? 0 : (i === 4 ? width - w : tickX - w / 2);
      x = Math.max(0, Math.min(width - w, x));
      return { topEl, botEl, w, x };
    });

    // Forward pass: push right to prevent overlaps
    for (let i = 1; i < items.length; i++) {
      const minX = items[i - 1].x + items[i - 1].w + gap;
      if (items[i].x < minX) items[i].x = minX;
    }

    // Clamp right edge and backward pass: push left if overflowing right
    const last = items[items.length - 1];
    if (last.x + last.w > width) {
      last.x = Math.max(0, width - last.w);
    }
    for (let i = items.length - 2; i >= 0; i--) {
      const maxX = items[i + 1].x - items[i].w - gap;
      if (items[i].x > maxX) items[i].x = Math.max(0, maxX);
    }

    // Center both top label and bottom % on the same resolved x so pairs stay aligned
    items.forEach(({ topEl, botEl, w, x }) => {
      const center = x + w / 2;
      topEl.style.left = `${center.toFixed(1)}px`;
      topEl.style.transform = 'translateX(-50%)';
      botEl.style.left = `${center.toFixed(1)}px`;
      botEl.style.transform = 'translateX(-50%)';
    });
  }

  // ===========================================================================
  // ASK PROF COMPOSER (Pre-filled Gmail / Mailto / Clipboard Dialog)
  // ===========================================================================

  function getActiveRecord() {
    if (!state.records || state.records.length === 0) return null;
    return state.records.find(r => r.id === state.selectedRecordId) || state.records[0];
  }

  function getInstructorEmail(activeRec) {
    const publishedEmail = activeRec && activeRec.published_sections && activeRec.published_sections.privacy_settings
      ? String(activeRec.published_sections.privacy_settings.instructorEmail || '').trim().toLowerCase()
      : '';
    if (publishedEmail && publishedEmail.includes('@')) return publishedEmail;
    if (typeof DEFAULT_INSTRUCTOR_EMAIL !== 'undefined' && DEFAULT_INSTRUCTOR_EMAIL) {
      return DEFAULT_INSTRUCTOR_EMAIL;
    }
    return 'johnfrancis.pedroso@msugensan.edu.ph';
  }

  function buildAskProfDraft() {
    const activeRec = getActiveRecord();
    const to = getInstructorEmail(activeRec);
    const topic = (document.getElementById('sp-ask-topic')?.value || 'Score / Grade Clarification').trim();
    const activityLabel = (document.getElementById('sp-ask-activity')?.value || '').trim();
    const rawMessage = (document.getElementById('sp-ask-message')?.value || '').trim();
    const userEmail = state.user ? (state.user.email || '') : '';

    let subject = '';
    const detailLines = [];

    if (activeRec && activeRec.published_sections) {
      const sec = activeRec.published_sections;
      const studentName = `${activeRec.first_name || ''} ${activeRec.last_name || ''}`.trim() || 'Student';
      const studentId = activeRec.student_id_number || '';
      subject = `[${sec.course_code} - ${sec.section_name}] ${topic} — ${studentName}${studentId ? ` (${studentId})` : ''}`;

      detailLines.push(`Student: ${studentName}${studentId ? ` (ID: ${studentId})` : ''}`);
      detailLines.push(`Email: ${activeRec.student_email || userEmail}`);
      detailLines.push(`Course: ${sec.course_code} — ${sec.course_title} (Section ${sec.section_name})`);
      if (activityLabel) {
        detailLines.push(`Activity: ${activityLabel}`);
      }
      detailLines.push(`Accumulated Score: ${Number(activeRec.weighted_total || 0).toFixed(2)}% (Tentative Grade: ${activeRec.official_grade || '—'})`);
    } else {
      subject = `[Student Portal] ${topic}${userEmail ? ` — ${userEmail}` : ''}`;
      if (userEmail) detailLines.push(`Signed-in Email: ${userEmail}`);
    }

    const bodyParts = [
      'Good day Prof,',
      '',
      rawMessage || '[Write your question or concern here]',
      '',
      '---',
      ...detailLines
    ];
    const body = bodyParts.join('\n');

    const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    const mailtoUrl = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

    return { to, subject, body, gmailUrl, mailtoUrl };
  }

  function updateAskProfPreview() {
    const previewEl = document.getElementById('sp-ask-subject-preview');
    if (!previewEl) return;
    const draft = buildAskProfDraft();
    previewEl.textContent = draft.subject;
  }

  function showAskProfFeedback(message, tone = 'success') {
    const el = document.getElementById('sp-ask-feedback');
    if (!el) return;
    if (!message) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    const classes = {
      success: 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800',
      info: 'bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200 border-blue-200 dark:border-blue-800',
      error: 'bg-rose-50 dark:bg-rose-950/50 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
    };
    el.className = `text-xs font-semibold px-3 py-2 rounded-xl border ${classes[tone] || classes.info}`;
    el.textContent = message;
    el.classList.remove('hidden');
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }

  function openAskProfDialog() {
    const dialog = document.getElementById('sp-ask-prof-dialog');
    if (!dialog) return;

    const activeRec = getActiveRecord();
    const instructorEmail = getInstructorEmail(activeRec);
    const userEmail = state.user ? (state.user.email || '') : '';

    const recipientEl = document.getElementById('sp-ask-recipient');
    if (recipientEl) recipientEl.textContent = instructorEmail;

    const contextEl = document.getElementById('sp-ask-context-bar');
    const topicSelect = document.getElementById('sp-ask-topic');
    const activityWrap = document.getElementById('sp-ask-activity-wrap');
    const activitySelect = document.getElementById('sp-ask-activity');

    if (activeRec && activeRec.published_sections) {
      const sec = activeRec.published_sections;
      if (contextEl) {
        contextEl.innerHTML = `
          <span class="font-bold text-[var(--sp-text)]">${escapeHtml(sec.course_code)}</span>
          <span>&bull; Section ${escapeHtml(sec.section_name)}</span>
          <span class="mx-1 opacity-40">|</span>
          <span>${escapeHtml(activeRec.first_name)} ${escapeHtml(activeRec.last_name)}</span>
          <span class="font-mono text-[11px] opacity-80">(${escapeHtml(activeRec.student_id_number)})</span>
        `;
      }
      if (activityWrap && activitySelect) {
        activityWrap.classList.remove('hidden');
        const config = sec.grading_config || { categories: [] };
        const rankings = activeRec.activity_rankings || { activities: {} };
        const optionsHtml = ['<option value="">General / Entire Course</option>'];
        (config.categories || []).forEach(cat => {
          const subs = cat.subActivities || [];
          if (subs.length === 0) return;
          const groupOpts = subs.map(sub => {
            const actRec = rankings.activities ? rankings.activities[sub.id] : null;
            const maxScore = actRec ? actRec.maxScore : (sub.maxScore || 100);
            const rawScore = actRec ? actRec.score : (Number(activeRec.scores?.[sub.id]) || 0);
            const label = `${sub.name} (Recorded: ${rawScore}/${maxScore})`;
            return `<option value="${escapeHtml(label)}">${escapeHtml(label)}</option>`;
          }).join('');
          optionsHtml.push(`<optgroup label="${escapeHtml(cat.name)}">${groupOpts}</optgroup>`);
        });
        activitySelect.innerHTML = optionsHtml.join('');
      }
      if (topicSelect && topicSelect.value === 'Portal / Missing Grades Access') {
        topicSelect.value = 'Score / Grade Clarification';
      }
    } else {
      if (contextEl) {
        contextEl.innerHTML = `Signed in as <span class="font-mono font-bold text-[var(--sp-text)]">${escapeHtml(userEmail || 'Student')}</span> &bull; No published course record matched yet`;
      }
      if (activityWrap && activitySelect) {
        activityWrap.classList.add('hidden');
        activitySelect.innerHTML = '<option value="">General / Entire Course</option>';
      }
      if (topicSelect) {
        topicSelect.value = 'Portal / Missing Grades Access';
      }
    }

    showAskProfFeedback('');
    updateAskProfPreview();

    if (!dialog.open) {
      dialog.showModal();
    }
  }

  function initAskProfHandlers() {
    const dialog = document.getElementById('sp-ask-prof-dialog');
    const openBtn = document.getElementById('sp-ask-prof-btn');
    const topicSelect = document.getElementById('sp-ask-topic');
    const activitySelect = document.getElementById('sp-ask-activity');
    const messageInput = document.getElementById('sp-ask-message');
    const gmailBtn = document.getElementById('sp-ask-gmail-btn');
    const mailtoBtn = document.getElementById('sp-ask-mailto-btn');
    const copyBtn = document.getElementById('sp-ask-copy-btn');
    const copyEmailBtn = document.getElementById('sp-ask-copy-email');

    if (openBtn) {
      openBtn.addEventListener('click', () => openAskProfDialog());
    }

    if (topicSelect) topicSelect.addEventListener('change', updateAskProfPreview);
    if (activitySelect) activitySelect.addEventListener('change', updateAskProfPreview);
    if (messageInput) {
      messageInput.addEventListener('input', () => {
        showAskProfFeedback('');
      });
    }

    if (gmailBtn) {
      gmailBtn.addEventListener('click', () => {
        const draft = buildAskProfDraft();
        window.open(draft.gmailUrl, '_blank', 'noopener,noreferrer');
        showAskProfFeedback('Opened Gmail compose in a new tab with your message pre-filled.', 'success');
      });
    }

    if (mailtoBtn) {
      mailtoBtn.addEventListener('click', () => {
        const draft = buildAskProfDraft();
        window.location.href = draft.mailtoUrl;
        showAskProfFeedback('Opening your default email app with your message pre-filled...', 'info');
      });
    }

    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const draft = buildAskProfDraft();
        const fullText = `To: ${draft.to}\nSubject: ${draft.subject}\n\n${draft.body}`;
        try {
          await copyTextToClipboard(fullText);
          showAskProfFeedback('Copied email address, subject, and message to clipboard!', 'success');
        } catch (_) {
          showAskProfFeedback('Could not access clipboard. Please copy the email manually.', 'error');
        }
      });
    }

    if (copyEmailBtn) {
      copyEmailBtn.addEventListener('click', async () => {
        const email = getInstructorEmail(getActiveRecord());
        try {
          await copyTextToClipboard(email);
          const original = copyEmailBtn.textContent;
          copyEmailBtn.textContent = 'Copied!';
          setTimeout(() => { copyEmailBtn.textContent = original; }, 1600);
        } catch (_) {}
      });
    }

    if (dialog) {
      dialog.addEventListener('close', () => {
        dialog.returnValue = '';
      });

      // Fallback for browsers without native <dialog closedby="any"> support (e.g., Safari)
      if (!('closedBy' in HTMLDialogElement.prototype)) {
        const isOutside = (e) => {
          const r = dialog.getBoundingClientRect();
          return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
        };
        let pressedOutside = false;
        dialog.addEventListener('pointerdown', (e) => {
          pressedOutside = isOutside(e);
        });
        dialog.addEventListener('pointerup', (e) => {
          if (pressedOutside && isOutside(e)) {
            dialog.close();
          }
          pressedOutside = false;
        });
      }
    }
  }

  function isAllowedPortalEmail(email) {
    if (typeof isAllowedInstitutionalEmail === 'function') {
      return isAllowedInstitutionalEmail(email);
    }
    return /^[^\s@]+@msugensan\.edu\.ph$/i.test(String(email || '').trim().toLowerCase());
  }

  async function initAuthHandlers() {
    const sb = await getPortalSupabaseClient();
    const allowedDomain = typeof ALLOWED_STUDENT_EMAIL_DOMAIN === 'string'
      ? ALLOWED_STUDENT_EMAIL_DOMAIN
      : 'msugensan.edu.ph';

    const emailForm = document.getElementById('sp-otp-email-form');
    const verifyForm = document.getElementById('sp-otp-verify-form');
    const googleBtn = document.getElementById('sp-google-btn');
    const signOutBtn = document.getElementById('sp-signout-btn');

    let isRejectingUnauthorized = false;

    async function handleSession(session) {
      const user = session ? session.user : null;
      if (!user) {
        state.user = null;
        showView('auth');
        return;
      }

      const email = String(user.email || '').trim().toLowerCase();
      if (!isAllowedPortalEmail(email)) {
        if (isRejectingUnauthorized) return;
        isRejectingUnauthorized = true;
        try {
          state.user = null;
          state.allRecords = [];
          state.records = [];
          state.selectedRecordId = null;
          await sb.auth.signOut();
          showView('auth');
          showAuthAlert(
            `Access restricted: "${email || 'this account'}" is not an @${allowedDomain} email. Please sign in with your @${allowedDomain} institutional account.`,
            'error'
          );
        } finally {
          isRejectingUnauthorized = false;
        }
        return;
      }

      state.user = user;
      await loadStudentRecords();
    }

    if (emailForm) {
      emailForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = (document.getElementById('sp-student-email')?.value || '').trim().toLowerCase();
        if (!email || !email.includes('@')) return;
        if (!isAllowedPortalEmail(email)) {
          verifyForm?.classList.add('hidden');
          showAuthAlert(`Only @${allowedDomain} institutional emails are allowed in the Student Portal.`, 'error');
          return;
        }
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
        if (!isAllowedPortalEmail(email)) {
          showAuthAlert(`Only @${allowedDomain} institutional emails are allowed in the Student Portal.`, 'error');
          return;
        }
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
              redirectTo: window.location.href.split('#')[0],
              queryParams: {
                hd: allowedDomain,
                prompt: 'select_account'
              }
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
        showAuthAlert('');
        showView('auth');
      });
    }

    sb.auth.onAuthStateChange((_event, session) => {
      handleSession(session);
    });

    const { data: { session } } = await sb.auth.getSession();
    await handleSession(session);
  }

  document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initAskProfHandlers();
    initAuthHandlers().catch(err => {
      console.error('[StudentPortal] Boot failed:', err);
      showView('auth');
      showAuthAlert(err.message || 'Unable to connect to Student Portal.', 'error');
    });
  });
})();

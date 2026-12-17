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
    allRecords: [],          // All returned student_records (for students: only own; for instructor: own published)
    records: [],             // Records currently displayed (filtered by semester / preview student)
    selectedSemester: 'all',
    previewSectionKey: 'all',
    previewStudentEmail: '',
    selectedRecordId: null,
    cohortScope: 'section'   // 'section' | 'subject'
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
    const canAskProf = viewName === 'dashboard' && Boolean(getInstructorEmail(getActiveRecord()));
    document.getElementById('sp-ask-prof-btn')?.classList.toggle('hidden', !canAskProf);
  }

  function syncVisibleRecords() {
    if (!state.isInstructor) {
      const semesters = [...new Set(state.allRecords.map(r => r.published_sections?.semester_key).filter(Boolean))];
      if (state.selectedSemester !== 'all' && !semesters.includes(state.selectedSemester)) {
        state.selectedSemester = 'all';
      }
      state.records = state.selectedSemester === 'all'
        ? state.allRecords
        : state.allRecords.filter(r => r.published_sections && r.published_sections.semester_key === state.selectedSemester);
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

      // Check if signed-in user is an active allowlisted instructor (strictly own-row RLS on faculty_accounts)
      state.isInstructor = false;
      if (state.user && state.user.email) {
        try {
          const { data: facRow } = await sb
            .from('faculty_accounts')
            .select('email, is_active')
            .eq('email', state.user.email.toLowerCase())
            .maybeSingle();
          state.isInstructor = Boolean(facRow && facRow.is_active !== false);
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
            instructor_name,
            instructor_email,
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

      // Record successful student portal access (fire-and-forget; skips instructor preview)
      if (!state.isInstructor && state.allRecords.length > 0) {
        const sectionIds = [...new Set(state.allRecords.map(r => r.section_id).filter(Boolean))];
        if (sectionIds.length > 0) {
          Promise.resolve(sb.rpc('record_student_portal_view', { p_section_ids: sectionIds }))
            .then((res) => {
              if (res && res.error) {
                console.warn('[StudentPortal] Could not record portal view:', res.error.message);
              }
            })
            .catch(() => {});
        }
      }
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
    const pctNum = Number(rankObj.percentile);
    const topPctNum = Number(rankObj.topPct);
    const rankNum = Number(rankObj.rank);
    const totalNum = Number(rankObj.total);
    if (!Number.isFinite(pctNum)) {
      return '<span class="text-xs text-[var(--sp-muted)]">—</span>';
    }
    const tone = getPercentileTone(pctNum);
    const hasExact = privacy.showExactRank && Number.isFinite(rankNum) && Number.isFinite(totalNum) && totalNum > 0;
    const rankStr = hasExact ? ` &bull; #${Math.round(rankNum)}/${Math.round(totalNum)}` : '';
    const topLabel = Number.isFinite(topPctNum) ? `Top ${Math.round(topPctNum)}%` : '';
    return `
      <span class="sp-rank-pill ${tone}" title="Scored higher than or equal to ${pctNum.toFixed(1)}% of the cohort">
        <span>${formatOrdinal(pctNum)} %ile</span>
        <span class="opacity-75 font-semibold">${topLabel}${rankStr}</span>
      </span>
    `;
  }

  function getPassingThreshold(gradingScale) {
    if (Array.isArray(gradingScale) && gradingScale.length > 0) {
      const passedMins = gradingScale
        .filter(item => item && String(item.status || '').toLowerCase() === 'passed')
        .map(item => Number(item.min))
        .filter(v => Number.isFinite(v) && v > 0);
      if (passedMins.length > 0) {
        return Math.min(...passedMins);
      }
      const gradeThree = gradingScale.find(item => item && String(item.grade || '').trim() === '3.00');
      if (gradeThree && Number.isFinite(Number(gradeThree.min)) && Number(gradeThree.min) > 0) {
        return Number(gradeThree.min);
      }
    }
    return 60;
  }

  function formatThresholdPct(val) {
    const num = Number(val);
    if (!Number.isFinite(num)) return '60%';
    return Number.isInteger(num) ? `${num}%` : `${num.toFixed(1)}%`;
  }

  function getNextGradeBracket(score, gradingScale, statusOverride) {
    if (statusOverride) return null;
    const numScore = Number(score);
    if (!Number.isFinite(numScore)) return null;

    const fallbackScale = [
      { grade: '1.00', min: 95.56 },
      { grade: '1.25', min: 91.11 },
      { grade: '1.50', min: 86.67 },
      { grade: '1.75', min: 82.22 },
      { grade: '2.00', min: 77.78 },
      { grade: '2.25', min: 73.33 },
      { grade: '2.50', min: 68.89 },
      { grade: '2.75', min: 64.44 },
      { grade: '3.00', min: 60.0 }
    ];
    const source = (Array.isArray(gradingScale) && gradingScale.length > 0) ? gradingScale : fallbackScale;
    const passingBrackets = source
      .filter(b => b && b.grade && Number.isFinite(Number(b.min)) && Number(b.min) > 0 && String(b.grade).trim() !== 'INC' && String(b.grade).trim() !== '5.00')
      .map(b => ({ grade: String(b.grade).trim(), min: Number(b.min) }))
      .sort((a, b) => a.min - b.min);

    if (passingBrackets.length === 0) return null;

    const next = passingBrackets.find(b => b.min > numScore + 0.005);
    if (next) {
      return {
        isTop: false,
        nextGrade: next.grade,
        min: next.min,
        delta: Math.max(0.1, next.min - numScore)
      };
    }

    const top = passingBrackets[passingBrackets.length - 1];
    return { isTop: true, topGrade: top.grade };
  }

  function renderDistributionBar(studentScore, stats, gradingScale) {
    if (!stats || !stats.count || stats.max <= stats.min) return '';
    const min = stats.min;
    const max = stats.max;
    const span = Math.max(1, max - min);
    const toPct = (v) => Math.max(0, Math.min(100, ((v - min) / span) * 100));

    const p25Left = toPct(stats.p25);
    const p75Left = toPct(stats.p75);
    const medLeft = toPct(stats.median);
    const youLeft = toPct(studentScore);

    const passScore = getPassingThreshold(gradingScale);
    const passLabel = formatThresholdPct(passScore);
    const passInRange = passScore >= min && passScore <= max;
    const passLeft = passInRange ? toPct(passScore) : null;

    const passMarkerHtml = passInRange
      ? `<div class="sp-dist-pass" style="left:${passLeft.toFixed(2)}%;" title="Passing Grade: ${passLabel}"></div>`
      : '';

    const passTopLabelHtml = passInRange
      ? `<span class="sp-dist-pass-label sp-dist-pass-label-top" data-pass-pos="${passLeft.toFixed(2)}" style="left:${passLeft.toFixed(2)}%;" title="Passing grade threshold for this subject (${passLabel})">Pass</span>`
      : '';

    const passBottomLabelHtml = passInRange
      ? `<span class="sp-dist-pass-label sp-dist-pass-label-bottom" data-pass-pos="${passLeft.toFixed(2)}" style="left:${passLeft.toFixed(2)}%;" title="Passing grade threshold for this subject (${passLabel})"><span class="sr-only">Pass </span>${passLabel}</span>`
      : '';

    let passRowHtml = '';
    if (!passInRange && passScore < min) {
      passRowHtml = `
        <div class="sp-dist-pass-row font-mono sp-tabular">
          <span class="sp-dist-pass-tag" data-pass-align="left" title="Passing grade (${passLabel}) is below the cohort minimum (${min.toFixed(1)}%) — entire cohort is passing">
            <span aria-hidden="true">&larr;</span>
            <span>Pass ${passLabel} (below min)</span>
          </span>
        </div>
      `;
    } else if (!passInRange) {
      passRowHtml = `
        <div class="sp-dist-pass-row font-mono sp-tabular">
          <span class="sp-dist-pass-tag" data-pass-align="right" title="Passing grade (${passLabel}) is above the current cohort maximum (${max.toFixed(1)}%)">
            <span>Pass ${passLabel} (above max)</span>
            <span aria-hidden="true">&rarr;</span>
          </span>
        </div>
      `;
    }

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
            <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full" style="background: var(--sp-pass-soft); border: 1px solid var(--sp-pass-border); color: var(--sp-pass);" title="Passing grade threshold for this subject">
              <span class="w-0 h-2.5 border-l-2 border-dashed" style="border-color: var(--sp-pass);" aria-hidden="true"></span>
              Pass <strong>${passLabel}</strong>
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
            ${passTopLabelHtml}
          </div>
          <svg class="sp-dist-connectors sp-dist-connectors-top" aria-hidden="true"></svg>
          <div class="sp-dist-track">
            <div class="sp-dist-iqr" style="left:${p25Left.toFixed(2)}%; width:${Math.max(2, p75Left - p25Left).toFixed(2)}%;" title="Middle 50% of class (${stats.p25.toFixed(1)}% – ${stats.p75.toFixed(1)}%)"></div>
            <div class="sp-dist-tick sp-dist-tick-end" style="left:0%;" title="Minimum: ${min.toFixed(1)}%"></div>
            <div class="sp-dist-tick sp-dist-tick-q" style="left:${p25Left.toFixed(2)}%;" title="Q1 (25th %ile): ${stats.p25.toFixed(1)}%"></div>
            <div class="sp-dist-median" style="left:${medLeft.toFixed(2)}%;" title="Class Median: ${stats.median.toFixed(1)}%"></div>
            <div class="sp-dist-tick sp-dist-tick-q" style="left:${p75Left.toFixed(2)}%;" title="Q3 (75th %ile): ${stats.p75.toFixed(1)}%"></div>
            <div class="sp-dist-tick sp-dist-tick-end" style="left:100%;" title="Maximum: ${max.toFixed(1)}%"></div>
            ${passMarkerHtml}
            <div class="sp-dist-you" style="left:${youLeft.toFixed(2)}%;" title="Your Score: ${Number(studentScore).toFixed(2)}%"></div>
          </div>
          <svg class="sp-dist-connectors sp-dist-connectors-bottom" aria-hidden="true"></svg>
          <div class="sp-dist-axis sp-dist-axis-bottom text-[10px] sm:text-[11px] font-mono font-semibold sp-tabular text-[var(--sp-text-secondary)] mt-2">
            <span class="sp-dist-label" data-dist-idx="0" data-dist-pos="0" style="left:0%;"><span class="sr-only">Min </span>${min.toFixed(1)}%</span>
            <span class="sp-dist-label" data-dist-idx="1" data-dist-pos="${p25Left.toFixed(2)}" style="left:${p25Left.toFixed(2)}%;"><span class="sr-only">Q1 </span>${stats.p25.toFixed(1)}%</span>
            <span class="sp-dist-label font-extrabold text-[var(--sp-text)]" data-dist-idx="2" data-dist-pos="${medLeft.toFixed(2)}" style="left:${medLeft.toFixed(2)}%;"><span class="sr-only">Median </span>${stats.median.toFixed(1)}%</span>
            <span class="sp-dist-label" data-dist-idx="3" data-dist-pos="${p75Left.toFixed(2)}" style="left:${p75Left.toFixed(2)}%;"><span class="sr-only">Q3 </span>${stats.p75.toFixed(1)}%</span>
            <span class="sp-dist-label" data-dist-idx="4" data-dist-pos="100" style="left:100%;"><span class="sr-only">Max </span>${max.toFixed(1)}%</span>
            ${passBottomLabelHtml}
          </div>
          ${passRowHtml}
        </div>
      </article>
    `;
  }

  function formatSubDistNum(val, isPct) {
    const num = Number(val);
    if (!Number.isFinite(num)) return '—';
    if (isPct) return `${num.toFixed(1)}%`;
    return Number.isInteger(num) ? String(num) : num.toFixed(1);
  }

  function renderSubActivityDistribution(studentValue, stats, opts = {}) {
    if (!stats || !stats.count) return '';
    const isPct = Boolean(opts.isPct);
    const maxScore = opts.maxScore;
    const min = Number(stats.min);
    const max = Number(stats.max);
    if (!Number.isFinite(min) || !Number.isFinite(max)) return '';

    const fmtAxis = (v) => formatSubDistNum(v, isPct);
    const fmtPill = (v) => isPct
      ? `${Number(v).toFixed(1)}%`
      : `${formatSubDistNum(v, false)}/${maxScore}`;

    if (max <= min) {
      return `
        <div class="sp-sub-dist">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span class="sp-sub-meta-label">Cohort Distribution</span>
            <span class="text-[11px] font-mono sp-tabular text-[var(--sp-muted)]">All cohort scores are ${fmtPill(min)}</span>
          </div>
        </div>
      `;
    }

    const span = max - min;
    const toPct = (v) => Math.max(0, Math.min(100, ((Number(v) - min) / span) * 100));

    const p25Left = toPct(stats.p25);
    const p75Left = toPct(stats.p75);
    const medLeft = toPct(stats.median);
    const youLeft = toPct(studentValue);

    return `
      <div class="sp-sub-dist">
        <div class="flex items-center justify-between gap-2 flex-wrap mb-2.5">
          <span class="sp-sub-meta-label">Cohort Distribution</span>
          <div class="flex items-center gap-1.5 text-[11px] font-mono sp-tabular flex-wrap">
            <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[var(--sp-surface)] border border-[var(--sp-border)] text-[var(--sp-text-secondary)]">
              <span class="w-1.5 h-1.5 rounded-full bg-[var(--sp-accent)]"></span>
              You <strong class="text-[var(--sp-text)]">${fmtPill(studentValue)}</strong>
            </span>
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--sp-surface)] border border-[var(--sp-border)] text-[var(--sp-muted)]">
              Med <strong class="text-[var(--sp-text)]">${fmtPill(stats.median)}</strong>
            </span>
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--sp-surface)] border border-[var(--sp-border)] text-[var(--sp-muted)]">
              Avg <strong class="text-[var(--sp-text)]">${isPct ? `${Number(stats.mean).toFixed(1)}%` : `${Number(stats.mean).toFixed(1)}/${maxScore}`}</strong>
            </span>
          </div>
        </div>
        <div class="pt-0.5 pb-0.5 px-1" data-dist-chart>
          <div class="sp-dist-axis sp-dist-axis-top text-[10px] font-bold uppercase tracking-wider text-[var(--sp-muted)] mb-2" aria-hidden="true">
            <span class="sp-dist-label" data-dist-idx="0" data-dist-pos="0" style="left:0%;">Min</span>
            <span class="sp-dist-label" data-dist-idx="1" data-dist-pos="${p25Left.toFixed(2)}" style="left:${p25Left.toFixed(2)}%;">Q1</span>
            <span class="sp-dist-label text-[var(--sp-text)]" data-dist-idx="2" data-dist-pos="${medLeft.toFixed(2)}" style="left:${medLeft.toFixed(2)}%;">Med</span>
            <span class="sp-dist-label" data-dist-idx="3" data-dist-pos="${p75Left.toFixed(2)}" style="left:${p75Left.toFixed(2)}%;">Q3</span>
            <span class="sp-dist-label" data-dist-idx="4" data-dist-pos="100" style="left:100%;">Max</span>
          </div>
          <svg class="sp-dist-connectors sp-dist-connectors-top" aria-hidden="true"></svg>
          <div class="sp-dist-track">
            <div class="sp-dist-iqr" style="left:${p25Left.toFixed(2)}%; width:${Math.max(2, p75Left - p25Left).toFixed(2)}%;" title="Middle 50% of class (${fmtPill(stats.p25)} – ${fmtPill(stats.p75)})"></div>
            <div class="sp-dist-tick sp-dist-tick-end" style="left:0%;" title="Minimum: ${fmtPill(min)}"></div>
            <div class="sp-dist-tick sp-dist-tick-q" style="left:${p25Left.toFixed(2)}%;" title="Q1 (25th %ile): ${fmtPill(stats.p25)}"></div>
            <div class="sp-dist-median" style="left:${medLeft.toFixed(2)}%;" title="Class Median: ${fmtPill(stats.median)}"></div>
            <div class="sp-dist-tick sp-dist-tick-q" style="left:${p75Left.toFixed(2)}%;" title="Q3 (75th %ile): ${fmtPill(stats.p75)}"></div>
            <div class="sp-dist-tick sp-dist-tick-end" style="left:100%;" title="Maximum: ${fmtPill(max)}"></div>
            <div class="sp-dist-you" style="left:${youLeft.toFixed(2)}%;" title="Your Score: ${fmtPill(studentValue)}"></div>
          </div>
          <svg class="sp-dist-connectors sp-dist-connectors-bottom" aria-hidden="true"></svg>
          <div class="sp-dist-axis sp-dist-axis-bottom text-[10px] sm:text-[11px] font-mono font-semibold sp-tabular text-[var(--sp-text-secondary)] mt-2">
            <span class="sp-dist-label" data-dist-idx="0" data-dist-pos="0" style="left:0%;"><span class="sr-only">Min </span>${fmtAxis(min)}</span>
            <span class="sp-dist-label" data-dist-idx="1" data-dist-pos="${p25Left.toFixed(2)}" style="left:${p25Left.toFixed(2)}%;"><span class="sr-only">Q1 </span>${fmtAxis(stats.p25)}</span>
            <span class="sp-dist-label font-extrabold text-[var(--sp-text)]" data-dist-idx="2" data-dist-pos="${medLeft.toFixed(2)}" style="left:${medLeft.toFixed(2)}%;"><span class="sr-only">Median </span>${fmtAxis(stats.median)}</span>
            <span class="sp-dist-label" data-dist-idx="3" data-dist-pos="${p75Left.toFixed(2)}" style="left:${p75Left.toFixed(2)}%;"><span class="sr-only">Q3 </span>${fmtAxis(stats.p75)}</span>
            <span class="sp-dist-label" data-dist-idx="4" data-dist-pos="100" style="left:100%;"><span class="sr-only">Max </span>${fmtAxis(max)}</span>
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

    return `
      <div class="sp-card p-4 space-y-3 no-print" style="background: var(--sp-accent-soft); border-color: var(--sp-accent-border);">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2">
            <span class="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider text-white" style="background: var(--sp-accent);">Instructor Preview</span>
            <span class="text-xs font-bold text-[var(--sp-text)]">Viewing your published students (${students.length})</span>
          </div>
          <span class="text-[11px] font-mono text-[var(--sp-muted)]">${escapeHtml(state.user?.email || '')}</span>
        </div>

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
            No sections have been published yet. Publish your sections from the hosted Faculty Portal &rarr; <strong>Class Record &amp; Roster &rarr; More Actions &rarr; Publish to Student Portal</strong>.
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
              : `You are signed in as <span class="font-mono font-bold text-slate-700 dark:text-slate-200">${escapeHtml(userEmail)}</span>, but no published subject records match this email yet. Please check with your subject instructor that grades have been published and that your roster email matches this address.`}
          </p>
        </div>
      `;
      bindInstructorPreviewEvents();
      return;
    }

    const activeRec = state.records.find(r => r.id === state.selectedRecordId) || state.records[0];
    const sec = activeRec.published_sections;
    const privacy = Object.assign({ showPercentile: true, showExactRank: true, showClassAvg: true, minCohortSize: 5 }, sec.privacy_settings || {});
    const hasSubjectScope = Boolean(sec.subject_stats && Number(sec.subject_stats.sectionCount) > 1);
    const scope = (state.cohortScope === 'subject' && hasSubjectScope) ? 'subject' : 'section';

    const overallStats = scope === 'subject' && sec.subject_stats ? sec.subject_stats.overall : (sec.section_stats ? sec.section_stats.overall : null);
    const buildOverallRank = (pctVal, rankVal, totalVal) => {
      if (pctVal === null || pctVal === undefined) return null;
      const pctNum = Number(pctVal);
      if (!Number.isFinite(pctNum)) return null;
      const rNum = (rankVal !== null && rankVal !== undefined) ? Number(rankVal) : null;
      const tNum = (totalVal !== null && totalVal !== undefined) ? Number(totalVal) : null;
      const hasExact = Number.isFinite(rNum) && Number.isFinite(tNum) && tNum > 0;
      const topPct = hasExact
        ? Math.max(1, Math.round((rNum / tNum) * 100))
        : Math.max(1, Math.min(100, Math.round(100 - pctNum)));
      return { rank: hasExact ? Math.round(rNum) : null, total: hasExact ? Math.round(tNum) : null, percentile: pctNum, topPct };
    };
    const overallRank = scope === 'subject'
      ? buildOverallRank(activeRec.subject_percentile, activeRec.subject_rank, activeRec.subject_total)
      : buildOverallRank(activeRec.section_percentile, activeRec.section_rank, activeRec.section_total);

    const weightedNum = Number(activeRec.weighted_total) || 0;
    const avgDelta = overallStats ? (weightedNum - overallStats.mean) : 0;
    const deltaStr = avgDelta >= 0 ? `+${avgDelta.toFixed(1)}% vs avg` : `${avgDelta.toFixed(1)}% vs avg`;
    const deltaClass = avgDelta >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400';
    const gradeTone = getGradeTone(activeRec.official_grade, activeRec.grade_status);
    const nextBracket = getNextGradeBracket(weightedNum, sec.grading_scale, activeRec.status_override);
    const canAskProf = Boolean(getInstructorEmail(activeRec));
    const publishedAt = new Date(activeRec.published_at);
    const publishedShortDate = publishedAt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    const publishedYear = publishedAt.getFullYear();
    const publishedTime = publishedAt.toLocaleTimeString(undefined, { timeStyle: 'short' });

    // Semester filter bar (shown when student has published records across >1 semester)
    const distinctSemesters = !state.isInstructor
      ? [...new Set(state.allRecords.map(r => r.published_sections?.semester_key).filter(Boolean))]
      : [];
    const semesterFilterHtml = distinctSemesters.length > 1 ? `
      <div class="flex items-center gap-1.5 flex-wrap no-print sp-animate-in" role="group" aria-label="Filter by Semester">
        <span class="text-[11px] font-extrabold uppercase tracking-[0.08em] text-[var(--sp-muted)] mr-1">Term:</span>
        <button type="button" data-select-semester="all" class="px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${state.selectedSemester === 'all' ? 'bg-[var(--sp-accent)] text-white border-transparent' : 'bg-[var(--sp-surface)] text-[var(--sp-text-secondary)] border-[var(--sp-border)]'}">
          All Terms (${state.allRecords.length})
        </button>
        ${distinctSemesters.map(sem => `
          <button type="button" data-select-semester="${escapeHtml(sem)}" class="px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${state.selectedSemester === sem ? 'bg-[var(--sp-accent)] text-white border-transparent' : 'bg-[var(--sp-surface)] text-[var(--sp-text-secondary)] border-[var(--sp-border)]'}">
            ${escapeHtml(sem)}
          </button>
        `).join('')}
      </div>
    ` : '';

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
    const avgLabel = scope === 'subject' ? 'Subject Avg' : 'Section Avg';

    const categoriesHtml = (config.categories || []).map((cat, idx) => {
      const catRec = rankings.categories ? rankings.categories[cat.id] : null;
      const catPct = catRec ? Number(catRec.pct) : (Number(activeRec.category_totals?.[cat.id]) || 0);
      const catStats = catStatsMap[cat.id];
      const catDistHtml = privacy.showClassAvg
        ? renderSubActivityDistribution(catPct, catStats, { isPct: true })
        : '';
      const catHeadingId = `sp-cat-heading-${escapeHtml(cat.id || idx)}`;

      const rowsHtml = (cat.subActivities || []).map(sub => {
        const actRec = rankings.activities ? rankings.activities[sub.id] : null;
        const maxScore = Number(actRec ? actRec.maxScore : (sub.maxScore || 100)) || 100;
        const rawScore = Number(actRec ? actRec.score : (activeRec.scores?.[sub.id] ?? 0)) || 0;
        const pct = Number(actRec ? actRec.pct : (maxScore > 0 ? Math.round((rawScore / maxScore) * 1000) / 10 : 0)) || 0;
        const pctClamped = Math.max(0, Math.min(100, pct));
        const actRank = actRec ? actRec[scope] : null;
        const st = actStatsMap[sub.id];
        const avgDisplay = st
          ? (scope === 'subject' ? `${Number(st.mean).toFixed(1)}%` : `${Number(st.mean).toFixed(1)}/${maxScore} (${Number(st.meanPct).toFixed(0)}%)`)
          : '—';

        const pctTone = getPercentileTone(pct);
        const barColor = getScaleBarColor(pct);
        const isZeroScore = rawScore <= 0;
        const subDistHtml = privacy.showClassAvg
          ? renderSubActivityDistribution(scope === 'subject' ? pct : rawScore, st, { isPct: scope === 'subject', maxScore })
          : '';
        const askActivityLabel = `${sub.name} (Recorded: ${rawScore}/${maxScore})`;

        return `
          <details class="sp-sub-item${isZeroScore ? ' sp-sub-item-missing' : ''}" name="sp-subactivity">
            <summary class="sp-sub-summary">
              <span class="sp-sub-title-group">
                <span class="sp-sub-chevron" aria-hidden="true">
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.25" d="M19 9l-7 7-7-7"/></svg>
                </span>
                <span class="sp-sub-name text-[13px] font-bold text-[var(--sp-text)]">${escapeHtml(sub.name)}</span>
                ${isZeroScore ? '<span class="sp-missing-pill">No score</span>' : ''}
              </span>
              <span class="sp-sub-score text-xs font-mono sp-tabular whitespace-nowrap">
                <span class="sp-mini-bar" aria-hidden="true"><span class="sp-mini-bar-fill" style="width:${pctClamped.toFixed(0)}%; background-color:${barColor};"></span></span>
                <span class="font-bold ${isZeroScore ? 'text-rose-600 dark:text-rose-400' : 'text-[var(--sp-text)]'}">${rawScore} <span class="text-[var(--sp-muted)] font-normal">/ ${maxScore}</span></span>
                <span class="text-[11px] font-bold px-1.5 py-0.5 rounded-md border ${pctTone}">${pct.toFixed(1)}%</span>
              </span>
            </summary>
            <div class="sp-sub-details">
              <div class="sp-sub-details-inner">
                <div class="sp-sub-meta-row">
                  ${privacy.showClassAvg ? `
                    <div class="sp-sub-meta-item">
                      <span class="sp-sub-meta-label">${avgLabel}</span>
                      <span class="sp-sub-meta-value text-xs font-mono font-bold sp-tabular text-[var(--sp-text)]">${avgDisplay}</span>
                    </div>
                  ` : ''}
                  <div class="sp-sub-meta-item">
                    <span class="sp-sub-meta-label">${escapeHtml(standingLabel)}</span>
                    <div>${renderRankBadge(actRank, privacy)}</div>
                  </div>
                </div>
                ${subDistHtml}
                ${canAskProf ? `
                  <div class="sp-sub-ask-row no-print">
                    <button type="button" class="sp-sub-ask-btn" data-ask-activity="${escapeHtml(askActivityLabel)}">
                      <svg class="w-3.5 h-3.5 shrink-0" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
                      <span>Question about this score? Ask Prof</span>
                    </button>
                  </div>
                ` : ''}
              </div>
            </div>
          </details>
        `;
      }).join('');

      const catWeightNum = Number(cat.weight) || 0;
      return `
        <details class="sp-card sp-cat-card sp-animate-in" style="animation-delay:${Math.min(260, 80 + idx * 55)}ms;">
          <summary class="sp-cat-header">
            <div class="sp-cat-header-top">
              <div class="sp-cat-title-group">
                <span class="sp-cat-chevron" aria-hidden="true">
                  <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.25" d="M19 9l-7 7-7-7"/></svg>
                </span>
                <span id="${catHeadingId}" class="text-[15px] sm:text-base font-extrabold tracking-tight text-[var(--sp-text)] truncate">${escapeHtml(cat.name)}</span>
                <span class="sp-cat-weight-pill font-mono sp-tabular">${catWeightNum}% weight</span>
              </div>
              <span class="text-sm sm:text-base font-extrabold font-mono sp-tabular text-[var(--sp-text)] shrink-0">${catPct.toFixed(1)}%</span>
            </div>
          </summary>
          <div role="region" aria-labelledby="${catHeadingId}" class="sp-sub-list">
            ${catDistHtml ? `<div class="sp-cat-dist">${catDistHtml}</div>` : ''}
            <div class="sp-sub-list-header" aria-hidden="true">
              <span>Activity / Exam</span>
              <span>Your Score</span>
            </div>
            <div class="sp-sub-items">
              ${rowsHtml}
            </div>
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

        ${hasSubjectScope ? `
          <div class="flex items-center gap-2 flex-wrap no-print">
            <div class="sp-segmented" role="group" aria-label="Cohort Scope">
              <button type="button" data-scope="section" data-active="${scope === 'section'}" aria-pressed="${scope === 'section'}" class="sp-segmented-btn">
                My Section
              </button>
              <button type="button" data-scope="subject" data-active="${scope === 'subject'}" aria-pressed="${scope === 'subject'}" class="sp-segmented-btn">
                All ${escapeHtml(sec.course_code)} (${Number(sec.subject_stats.sectionCount) || 0} Sec)
              </button>
            </div>
          </div>
        ` : ''}
      </div>

      ${semesterFilterHtml}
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
          ${activeRec.status_override
            ? `<div class="sp-kpi-sub">Status: ${escapeHtml(activeRec.status_override)}</div>`
            : (nextBracket && nextBracket.isTop
              ? `<div class="sp-kpi-sub font-semibold text-emerald-600 dark:text-emerald-400">Top bracket (${escapeHtml(nextBracket.topGrade)}) &bull; Tentative</div>`
              : (nextBracket
                ? `<div class="sp-kpi-sub font-semibold text-[var(--sp-text-secondary)] sp-tabular" title="Needs ${nextBracket.min.toFixed(2)}% for ${escapeHtml(nextBracket.nextGrade)} (not yet final)">+${nextBracket.delta.toFixed(1)}% to reach ${escapeHtml(nextBracket.nextGrade)}</div>`
                : '<div class="sp-kpi-sub">Not yet final</div>'))}
        </article>

        <article class="sp-card sp-kpi-card">
          <div class="sp-kpi-label">${scope === 'subject' ? 'Subject Percentile' : 'Section Percentile'}</div>
          ${overallRank && privacy.showPercentile ? `
            <div class="sp-kpi-value" style="color: var(--sp-accent);">${formatOrdinal(overallRank.percentile)}</div>
            <div class="sp-kpi-sub font-semibold text-[var(--sp-text-secondary)] sp-tabular">
              Top ${overallRank.topPct}%${privacy.showExactRank && overallRank.rank !== null && overallRank.total !== null ? ` &bull; Rank #${overallRank.rank}/${overallRank.total}` : ''}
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

      ${privacy.showClassAvg ? renderDistributionBar(weightedNum, overallStats, sec.grading_scale) : ''}

      <!-- Breakdown Section Header -->
      <div class="flex items-center justify-between gap-3 flex-wrap pt-1 no-print sp-animate-in sp-stagger-3">
        <h2 class="text-xs font-extrabold uppercase tracking-[0.08em] text-[var(--sp-muted)]">Scores &amp; Percentiles</h2>
        ${(config.categories || []).length > 0 ? `
          <button type="button" data-toggle-all-cats class="sp-btn-toggle-all">Expand all</button>
        ` : ''}
      </div>

      <div class="space-y-4">${categoriesHtml}</div>
    `;

    bindInstructorPreviewEvents();
    bindDashboardEvents();
  }

  function bindInstructorPreviewEvents() {
    if (!state.isInstructor) return;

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

    root.querySelectorAll('[data-select-semester]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedSemester = btn.getAttribute('data-select-semester') || 'all';
        syncVisibleRecords();
        renderDashboard();
      });
    });

    root.querySelectorAll('[data-select-record]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedRecordId = btn.getAttribute('data-select-record');
        renderDashboard();
        const canAskProf = Boolean(getInstructorEmail(getActiveRecord()));
        document.getElementById('sp-ask-prof-btn')?.classList.toggle('hidden', !canAskProf);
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

    root.querySelectorAll('[data-ask-activity]').forEach(btn => {
      btn.addEventListener('click', () => {
        openAskProfDialog({ activityLabel: btn.getAttribute('data-ask-activity') || '' });
      });
    });

    const toggleAllBtn = root.querySelector('[data-toggle-all-cats]');
    const syncToggleAllLabel = () => {
      if (!toggleAllBtn) return;
      const cards = [...root.querySelectorAll('details.sp-cat-card')];
      const allOpen = cards.length > 0 && cards.every(c => c.open);
      toggleAllBtn.textContent = allOpen ? 'Collapse all' : 'Expand all';
      toggleAllBtn.setAttribute('aria-expanded', String(allOpen));
    };
    if (toggleAllBtn) {
      syncToggleAllLabel();
      toggleAllBtn.addEventListener('click', () => {
        const cards = [...root.querySelectorAll('details.sp-cat-card')];
        const shouldOpen = cards.some(c => !c.open);
        cards.forEach(card => {
          if (shouldOpen && !card.open) {
            card._spSkipAutoScroll = true;
          }
          card.open = shouldOpen;
          if (shouldOpen) {
            const chart = card.querySelector(':scope > .sp-sub-list > .sp-cat-dist [data-dist-chart]');
            if (chart && !chart._spLastWidth) {
              layoutDistributionLabels(chart);
            }
          }
        });
        syncToggleAllLabel();
      });
    }
    root.querySelectorAll('details.sp-cat-card').forEach(card => {
      card.addEventListener('toggle', syncToggleAllLabel);
    });

    bindAccordionBehavior(root);

    if (state.distResizeObserver) {
      state.distResizeObserver.disconnect();
      state.distResizeObserver = null;
    }

    const distCharts = [...root.querySelectorAll('[data-dist-chart]')];
    if (distCharts.length > 0) {
      const runAllLayouts = () => distCharts.forEach(layoutDistributionLabels);
      runAllLayouts();
      requestAnimationFrame(runAllLayouts);
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(runAllLayouts);
      }
      if (typeof ResizeObserver === 'function') {
        state.distResizeObserver = new ResizeObserver((entries) => {
          entries.forEach(entry => {
            const chartEl = entry.target;
            const nextWidth = Math.round(entry.contentRect ? entry.contentRect.width : chartEl.clientWidth);
            if (nextWidth > 0 && chartEl._spLastWidth !== nextWidth) {
              layoutDistributionLabels(chartEl);
            }
          });
        });
        distCharts.forEach(chart => state.distResizeObserver.observe(chart));
      }
    }
  }

  let cancelDetailsScroll = null;

  function computeDetailsScrollDelta(details) {
    if (!details || !details.isConnected) return 0;
    const rect = details.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    if (vh <= 0) return 0;

    const topPad = 16;
    let bottomPad = 20;

    const fab = document.getElementById('sp-ask-prof-btn');
    if (fab && !fab.classList.contains('hidden')) {
      const fabRect = fab.getBoundingClientRect();
      if (fabRect.width > 0 && fabRect.height > 0 && fabRect.left < rect.right && fabRect.right > rect.left) {
        bottomPad = Math.max(bottomPad, Math.ceil(vh - fabRect.top) + 12);
      }
    }

    const visibleTop = topPad;
    const visibleBottom = Math.max(visibleTop + 48, vh - bottomPad);

    if (rect.bottom > visibleBottom) {
      return Math.min(rect.bottom - visibleBottom, rect.top - visibleTop);
    }

    if (rect.top < visibleTop) {
      return rect.top - visibleTop;
    }

    return 0;
  }

  function ensureDetailsVisible(details) {
    if (!details || !details.open || !details.isConnected) return;

    if (typeof cancelDetailsScroll === 'function') {
      cancelDetailsScroll();
      cancelDetailsScroll = null;
    }

    const reducedMotion = Boolean(
      typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );

    if (reducedMotion) {
      requestAnimationFrame(() => {
        if (!details.open || !details.isConnected) return;
        const delta = computeDetailsScrollDelta(details);
        if (Math.abs(delta) >= 1) {
          window.scrollBy(0, delta);
        }
      });
      return;
    }

    // Track the 360ms expand transition frame-by-frame so scrolling stays in lockstep
    // with ::details-content / WAAPI height growth (including at the bottom of the page).
    const TRACK_MS = 460;
    const startTime = performance.now();
    let rafId = 0;
    let stopped = false;

    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      window.removeEventListener('wheel', cleanup);
      window.removeEventListener('touchstart', cleanup);
      if (cancelDetailsScroll === cleanup) {
        cancelDetailsScroll = null;
      }
    };

    cancelDetailsScroll = cleanup;
    window.addEventListener('wheel', cleanup, { passive: true, once: true });
    window.addEventListener('touchstart', cleanup, { passive: true, once: true });

    const step = (now) => {
      if (stopped || !details.open || details.classList.contains('is-closing') || !details.isConnected) {
        cleanup();
        return;
      }

      const delta = computeDetailsScrollDelta(details);
      if (Math.abs(delta) >= 1) {
        window.scrollBy(0, delta);
      }

      if (now - startTime < TRACK_MS) {
        rafId = requestAnimationFrame(step);
      } else {
        cleanup();
      }
    };

    rafId = requestAnimationFrame(step);
  }

  function bindAccordionBehavior(root) {
    const supportsNativeName = typeof HTMLDetailsElement !== 'undefined'
      && Object.hasOwn(HTMLDetailsElement.prototype, 'name');

    // Sync category cohort distribution labels & viewport visibility when a category card opens,
    // and collapse any expanded subactivities inside it when the category card closes.
    root.querySelectorAll('details.sp-cat-card').forEach(details => {
      details.addEventListener('toggle', () => {
        if (!details.open) {
          delete details._spSkipAutoScroll;
          details.querySelectorAll('details.sp-sub-item[open]').forEach(sub => {
            sub.open = false;
          });
          return;
        }
        const chart = details.querySelector(':scope > .sp-sub-list > .sp-cat-dist [data-dist-chart]');
        if (chart && !chart._spLastWidth) {
          layoutDistributionLabels(chart);
        }
        if (details._spSkipAutoScroll) {
          delete details._spSkipAutoScroll;
          return;
        }
        ensureDetailsVisible(details);
      });
    });

    // Sync distribution labels when a subactivity opens, and enforce exclusive
    // accordion behavior where the native <details name> attribute is unsupported.
    root.querySelectorAll('details.sp-sub-item').forEach(details => {
      details.addEventListener('toggle', () => {
        if (!details.open) return;

        if (!supportsNativeName && details.hasAttribute('name')) {
          const groupName = details.getAttribute('name');
          root.querySelectorAll('details.sp-sub-item[name]').forEach(other => {
            if (other !== details && other.getAttribute('name') === groupName && other.open) {
              other.open = false;
            }
          });
        }

        const chart = details.querySelector('[data-dist-chart]');
        if (chart && !chart._spLastWidth) {
          layoutDistributionLabels(chart);
        }

        ensureDetailsVisible(details);
      });
    });

    const supportsNativeAnim = typeof CSS !== 'undefined'
      && typeof CSS.supports === 'function'
      && CSS.supports('interpolate-size', 'allow-keywords')
      && CSS.supports('selector(::details-content)');
    if (supportsNativeAnim) return;

    const prefersReduced = () => typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const EASING = 'cubic-bezier(0.32, 0.72, 0, 1)';
    const DURATION = 360;
    const controllers = new Map();

    const attachFallback = (details, summarySel, contentSel, innerSel) => {
      const summary = details.querySelector(summarySel);
      const content = details.querySelector(contentSel);
      if (!summary || !content || typeof content.animate !== 'function') return;
      const inner = innerSel ? content.querySelector(innerSel) : null;

      let activeAnim = null;
      let innerAnim = null;
      let isClosing = false;

      const cancelActive = () => {
        if (activeAnim) {
          activeAnim.cancel();
          activeAnim = null;
        }
        if (innerAnim) {
          innerAnim.cancel();
          innerAnim = null;
        }
      };

      const closeAnimated = () => {
        if (!details.open || isClosing) return;
        const currentHeight = content.getBoundingClientRect().height;
        const currentOpacity = inner ? getComputedStyle(inner).opacity : '1';
        const currentTransform = inner ? getComputedStyle(inner).transform : 'none';
        cancelActive();

        isClosing = true;
        details.classList.add('is-closing');
        const cs = getComputedStyle(content);
        const padTop = cs.paddingTop;
        const padBottom = cs.paddingBottom;
        content.style.overflow = 'hidden';
        activeAnim = content.animate([
          { height: `${currentHeight}px`, paddingTop: padTop, paddingBottom: padBottom },
          { height: '0px', paddingTop: '0px', paddingBottom: '0px' }
        ], { duration: DURATION, easing: EASING });
        if (inner) {
          innerAnim = inner.animate([
            { opacity: currentOpacity, transform: currentTransform === 'none' ? 'translateY(0)' : currentTransform },
            { opacity: 0, transform: 'translateY(-6px)' }
          ], { duration: 180, easing: 'ease', fill: 'forwards' });
        }
        activeAnim.onfinish = () => {
          details.open = false;
          details.classList.remove('is-closing');
          content.style.overflow = '';
          if (innerAnim) {
            innerAnim.cancel();
            innerAnim = null;
          }
          isClosing = false;
          activeAnim = null;
        };
        activeAnim.oncancel = () => {
          details.classList.remove('is-closing');
          content.style.overflow = '';
          isClosing = false;
        };
      };

      const openAnimated = () => {
        const wasOpen = details.open;
        const currentHeight = content.getBoundingClientRect().height;
        const currentOpacity = inner ? getComputedStyle(inner).opacity : '1';
        const currentTransform = inner ? getComputedStyle(inner).transform : 'none';
        cancelActive();

        // Collect open sibling controllers before mutating DOM so close + open run in lockstep
        const siblingsToClose = [];
        const groupName = details.getAttribute('name');
        if (groupName) {
          root.querySelectorAll('details.sp-sub-item[name]').forEach(other => {
            if (other !== details && other.getAttribute('name') === groupName && other.open) {
              siblingsToClose.push(other);
            }
          });
        }

        isClosing = false;
        details.classList.remove('is-closing');
        const startHeight = wasOpen ? currentHeight : 0;
        details.open = true;

        const chart = details.querySelector('[data-dist-chart]');
        if (chart && !chart._spLastWidth) layoutDistributionLabels(chart);

        const cs = getComputedStyle(content);
        const padTop = cs.paddingTop;
        const padBottom = cs.paddingBottom;
        const targetHeight = content.getBoundingClientRect().height;

        siblingsToClose.forEach(other => {
          const ctrl = controllers.get(other);
          if (ctrl) ctrl.closeAnimated();
          else other.open = false;
        });

        content.style.overflow = 'hidden';
        activeAnim = content.animate([
          {
            height: `${startHeight}px`,
            paddingTop: startHeight > 0 ? padTop : '0px',
            paddingBottom: startHeight > 0 ? padBottom : '0px'
          },
          { height: `${targetHeight}px`, paddingTop: padTop, paddingBottom: padBottom }
        ], { duration: DURATION, easing: EASING });
        if (inner) {
          innerAnim = inner.animate([
            {
              opacity: wasOpen ? currentOpacity : 0,
              transform: wasOpen && currentTransform !== 'none' ? currentTransform : 'translateY(-6px)'
            },
            { opacity: 1, transform: 'translateY(0)' }
          ], { duration: DURATION, easing: EASING });
        }
        activeAnim.onfinish = () => {
          content.style.overflow = '';
          activeAnim = null;
          innerAnim = null;
        };
        activeAnim.oncancel = () => {
          content.style.overflow = '';
        };
      };

      controllers.set(details, { closeAnimated });

      summary.addEventListener('click', (e) => {
        if (prefersReduced()) return;
        e.preventDefault();
        if (details.open && !isClosing) {
          closeAnimated();
        } else {
          openAnimated();
        }
      });
    };

    root.querySelectorAll('details.sp-cat-card').forEach(details => {
      attachFallback(details, ':scope > summary.sp-cat-header', ':scope > .sp-sub-list', ':scope > .sp-sub-items');
    });

    root.querySelectorAll('details.sp-sub-item').forEach(details => {
      attachFallback(details, ':scope > summary.sp-sub-summary', ':scope > .sp-sub-details', ':scope > .sp-sub-details-inner');
    });
  }

  function layoutDistributionLabels(chartEl) {
    if (!chartEl) return;
    const track = chartEl.querySelector('.sp-dist-track');
    const topAxis = chartEl.querySelector('.sp-dist-axis-top');
    const botAxis = chartEl.querySelector('.sp-dist-axis-bottom');
    const topSvg = chartEl.querySelector('.sp-dist-connectors-top');
    const botSvg = chartEl.querySelector('.sp-dist-connectors-bottom');
    const topLabels = [...chartEl.querySelectorAll('.sp-dist-axis-top .sp-dist-label')];
    const botLabels = [...chartEl.querySelectorAll('.sp-dist-axis-bottom .sp-dist-label')];
    if (!track || !topAxis || !botAxis || topLabels.length !== 5 || botLabels.length !== 5) return;

    const width = track.clientWidth;
    if (width <= 0) return;
    chartEl._spLastWidth = Math.round(chartEl.clientWidth || width);
    const trackOffset = track.clientLeft || 0;
    const axisWidth = track.offsetWidth || width;

    const items = topLabels.map((topEl, i) => {
      const botEl = botLabels[i];
      const posPct = Number(topEl.getAttribute('data-dist-pos')) || 0;
      const w = Math.max(topEl.offsetWidth, botEl.offsetWidth, 16);
      const tickX = trackOffset + (posPct / 100) * width;
      let x = i === 0 ? 0 : (i === 4 ? axisWidth - w : tickX - w / 2);
      x = Math.max(0, Math.min(axisWidth - w, x));
      return { topEl, botEl, w, x, tickX, center: 0, idx: i };
    });

    const preferredGap = width < 380 ? 10 : 12;
    const totalLabelW = items.reduce((sum, item) => sum + item.w, 0);
    const maxFittingGap = Math.floor((axisWidth - totalLabelW) / (items.length - 1));
    const gap = Math.max(4, Math.min(preferredGap, maxFittingGap));

    // Forward pass: push right to prevent overlaps
    for (let i = 1; i < items.length; i++) {
      const minX = items[i - 1].x + items[i - 1].w + gap;
      if (items[i].x < minX) items[i].x = minX;
    }

    // Clamp right edge and backward pass: push left if overflowing right
    const last = items[items.length - 1];
    if (last.x + last.w > axisWidth) {
      last.x = Math.max(0, axisWidth - last.w);
    }
    for (let i = items.length - 2; i >= 0; i--) {
      const maxX = items[i + 1].x - items[i].w - gap;
      if (items[i].x > maxX) items[i].x = Math.max(0, maxX);
    }

    // Center both top label and bottom % on the same resolved x so pairs stay aligned
    items.forEach((item) => {
      item.center = item.x + item.w / 2;
      item.topEl.style.left = `${item.center.toFixed(1)}px`;
      item.topEl.style.transform = 'translateX(-50%)';
      item.botEl.style.left = `${item.center.toFixed(1)}px`;
      item.botEl.style.transform = 'translateX(-50%)';
    });

    // Align PASS (above) and threshold % (below) directly on the vertical pass line;
    // stagger vertically if colliding with a quartile label instead of shifting sideways.
    let passTickX = null;
    const passTopEl = chartEl.querySelector('.sp-dist-pass-label-top[data-pass-pos]');
    const passBotEl = chartEl.querySelector('.sp-dist-pass-label-bottom[data-pass-pos]');
    if (passTopEl && passBotEl) {
      const passPosPct = Number(passTopEl.getAttribute('data-pass-pos'));
      if (Number.isFinite(passPosPct)) {
        const tickX = trackOffset + (passPosPct / 100) * width;
        passTickX = tickX;
        const topW = passTopEl.offsetWidth || 28;
        const botW = passBotEl.offsetWidth || 24;
        const topCenter = Math.max(topW / 2, Math.min(axisWidth - topW / 2, tickX));
        const botCenter = Math.max(botW / 2, Math.min(axisWidth - botW / 2, tickX));

        passTopEl.style.left = `${topCenter.toFixed(1)}px`;
        passTopEl.style.transform = 'translateX(-50%)';
        passBotEl.style.left = `${botCenter.toFixed(1)}px`;
        passBotEl.style.transform = 'translateX(-50%)';

        const overlapsAny = (center, halfW, labelEls) => labelEls.some((el, idx) => {
          const otherHalfW = (el.offsetWidth || 16) / 2;
          return Math.abs(center - items[idx].center) < (halfW + otherHalfW + gap);
        });

        topAxis.classList.toggle('sp-dist-axis-stagger-top', overlapsAny(topCenter, topW / 2, topLabels));
        botAxis.classList.toggle('sp-dist-axis-stagger-bottom', overlapsAny(botCenter, botW / 2, botLabels));
      }
    } else {
      topAxis.classList.remove('sp-dist-axis-stagger-top');
      botAxis.classList.remove('sp-dist-axis-stagger-bottom');
    }

    // Draw smooth SVG leader arrows whenever any label is displaced from its true tick on the bar
    const isDisplaced = (item) => {
      if (item.idx === 0 || item.idx === 4) {
        return item.tickX < item.x - 2 || item.tickX > item.x + item.w + 2;
      }
      return Math.abs(item.center - item.tickX) > 4;
    };
    const hasLeaders = Boolean(topSvg && botSvg && items.some(isDisplaced));
    chartEl.classList.toggle('sp-dist-has-leaders', hasLeaders);

    if (topSvg && botSvg) {
      if (!hasLeaders) {
        topSvg.innerHTML = '';
        botSvg.innerHTML = '';
      } else {
        const H = 20;
        const midTop = (H * 0.48).toFixed(1);
        const midBot = (H * 0.52).toFixed(1);
        const topPaths = [];
        const botPaths = [];

        if (passTickX !== null) {
          const px = Math.max(1, Math.min(axisWidth - 1, passTickX)).toFixed(1);
          topPaths.push(`<line class="sp-dist-leader-pass" x1="${px}" y1="0" x2="${px}" y2="${H}" />`);
          botPaths.push(`<line class="sp-dist-leader-pass" x1="${px}" y1="0" x2="${px}" y2="${H}" />`);
        }

        // Draw Median last so its stronger leader arrow renders cleanly on top when ticks coincide
        const drawOrder = [0, 1, 3, 4, 2];
        drawOrder.forEach((idx) => {
          const item = items[idx];
          const displaced = isDisplaced(item);
          if ((idx === 0 || idx === 4) && !displaced) return;

          const x1 = item.center;
          const x2 = Math.max(1.5, Math.min(axisWidth - 1.5, item.tickX));
          const x1s = x1.toFixed(1);
          const x2s = x2.toFixed(1);
          const lineCls = idx === 2 ? 'sp-dist-leader sp-dist-leader-med' : 'sp-dist-leader';
          const arrowCls = idx === 2 ? 'sp-dist-arrow sp-dist-arrow-med' : 'sp-dist-arrow';
          const straight = Math.abs(x1 - x2) <= 1.5;

          const topCurve = straight
            ? `M ${x2s},1 L ${x2s},${(H - 5).toFixed(1)}`
            : `M ${x1s},1 C ${x1s},${midTop} ${x2s},${midTop} ${x2s},${(H - 5).toFixed(1)}`;
          const topHead = `${(x2 - 3.2).toFixed(1)},${(H - 5.5).toFixed(1)} ${(x2 + 3.2).toFixed(1)},${(H - 5.5).toFixed(1)} ${x2s},${(H - 1).toFixed(1)}`;
          topPaths.push(`<path class="${lineCls}" d="${topCurve}" /><polygon class="${arrowCls}" points="${topHead}" />`);

          const botCurve = straight
            ? `M ${x2s},${(H - 1).toFixed(1)} L ${x2s},5`
            : `M ${x1s},${(H - 1).toFixed(1)} C ${x1s},${midBot} ${x2s},${midBot} ${x2s},5`;
          const botHead = `${(x2 - 3.2).toFixed(1)},5.5 ${(x2 + 3.2).toFixed(1)},5.5 ${x2s},1`;
          botPaths.push(`<path class="${lineCls}" d="${botCurve}" /><polygon class="${arrowCls}" points="${botHead}" />`);
        });

        topSvg.setAttribute('viewBox', `0 0 ${axisWidth} ${H}`);
        topSvg.style.height = `${H}px`;
        topSvg.innerHTML = topPaths.join('');

        botSvg.setAttribute('viewBox', `0 0 ${axisWidth} ${H}`);
        botSvg.style.height = `${H}px`;
        botSvg.innerHTML = botPaths.join('');
      }
    }
  }

  // ===========================================================================
  // ASK PROF COMPOSER (Pre-filled Gmail / Mailto / Clipboard Dialog)
  // ===========================================================================

  function getActiveRecord() {
    if (!state.records || state.records.length === 0) return null;
    return state.records.find(r => r.id === state.selectedRecordId) || state.records[0];
  }

  function getInstructorEmail(activeRec) {
    const directEmail = activeRec && activeRec.published_sections
      ? String(activeRec.published_sections.instructor_email || '').trim().toLowerCase()
      : '';
    if (directEmail && directEmail.includes('@')) return directEmail;

    const legacyEmail = activeRec && activeRec.published_sections && activeRec.published_sections.privacy_settings
      ? String(activeRec.published_sections.privacy_settings.instructorEmail || '').trim().toLowerCase()
      : '';
    if (legacyEmail && legacyEmail.includes('@')) return legacyEmail;

    return '';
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

  function openAskProfDialog(preset = null) {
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
      if (preset && preset.activityLabel && activitySelect) {
        const hasMatch = [...activitySelect.options].some(opt => opt.value === preset.activityLabel);
        if (hasMatch) {
          activitySelect.value = preset.activityLabel;
        }
        if (topicSelect) {
          topicSelect.value = 'Score / Grade Clarification';
        }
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

  function extractOAuthCallbackError() {
    try {
      const searchParams = new URLSearchParams(window.location.search || '');
      const hashStr = String(window.location.hash || '').replace(/^#/, '');
      const hashParams = new URLSearchParams(hashStr);
      const errCode = searchParams.get('error') || hashParams.get('error') || '';
      const errDesc = searchParams.get('error_description') || hashParams.get('error_description') || '';
      if (!errCode && !errDesc) return '';
      const cleanDesc = String(errDesc || errCode).replace(/\+/g, ' ').trim();
      return cleanDesc || 'Google Sign-In failed. Please try again.';
    } catch (_) {
      return '';
    }
  }

  function hasOAuthCodeInUrl() {
    try {
      return new URLSearchParams(window.location.search || '').has('code');
    } catch (_) {
      return false;
    }
  }

  async function initAuthHandlers() {
    // Capture OAuth callback params before Supabase SDK initializes and strips them
    const callbackError = extractOAuthCallbackError();
    const hadAuthCode = hasOAuthCodeInUrl();

    const sb = await getPortalSupabaseClient();
    const allowedDomain = typeof ALLOWED_STUDENT_EMAIL_DOMAIN === 'string'
      ? ALLOWED_STUDENT_EMAIL_DOMAIN
      : 'msugensan.edu.ph';

    const googleBtn = document.getElementById('sp-google-btn');
    const signOutBtn = document.getElementById('sp-signout-btn');

    let isRejectingUnauthorized = false;
    let activeUserKey = null;
    let loadingUserKey = null;

    async function handleSession(session, eventName = '') {
      const user = session ? session.user : null;
      if (!user) {
        activeUserKey = null;
        loadingUserKey = null;
        state.user = null;
        state.allRecords = [];
        state.records = [];
        state.selectedRecordId = null;
        showView('auth');
        return;
      }

      const email = String(user.email || '').trim().toLowerCase();
      if (!isAllowedPortalEmail(email)) {
        if (isRejectingUnauthorized) return;
        isRejectingUnauthorized = true;
        try {
          activeUserKey = null;
          loadingUserKey = null;
          state.user = null;
          state.allRecords = [];
          state.records = [];
          state.selectedRecordId = null;
          await sb.auth.signOut();
          showView('auth');
          showAuthAlert(
            `Access restricted: "${email || 'this account'}" is not an @${allowedDomain} email. Please sign in with your @${allowedDomain} institutional Google account.`,
            'error'
          );
        } finally {
          isRejectingUnauthorized = false;
        }
        return;
      }

      const userKey = user.id || email;
      state.user = user;

      // Skip redundant reloads on duplicate INITIAL_SESSION / getSession(),
      // TOKEN_REFRESHED, or tab-focus SIGNED_IN events for the same user.
      if (eventName === 'TOKEN_REFRESHED' || activeUserKey === userKey || loadingUserKey === userKey) {
        return;
      }

      loadingUserKey = userKey;
      try {
        await loadStudentRecords();
        activeUserKey = userKey;
      } finally {
        if (loadingUserKey === userKey) {
          loadingUserKey = null;
        }
      }
    }

    if (googleBtn) {
      googleBtn.addEventListener('click', async () => {
        try {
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
          showAuthAlert(err.message || 'Could not start Google Sign-In. Please try again.', 'error');
        }
      });
    }

    if (signOutBtn) {
      signOutBtn.addEventListener('click', async () => {
        await sb.auth.signOut();
        activeUserKey = null;
        loadingUserKey = null;
        state.user = null;
        state.allRecords = [];
        state.records = [];
        state.selectedRecordId = null;
        showAuthAlert('');
        showView('auth');
      });
    }

    let initialSessionReceived = false;
    sb.auth.onAuthStateChange((event, session) => {
      if (event === 'INITIAL_SESSION') {
        initialSessionReceived = true;
      }
      // Defer async Supabase queries out of the auth callback to avoid lock contention
      setTimeout(() => {
        handleSession(session, event);
      }, 0);
    });

    const { data: { session }, error: sessionError } = await sb.auth.getSession();
    if (!initialSessionReceived) {
      await handleSession(session, 'INITIAL_SESSION');
    }

    if (!session) {
      if (callbackError) {
        showAuthAlert(callbackError, 'error');
      } else if (sessionError && sessionError.message) {
        showAuthAlert(sessionError.message, 'error');
      } else if (hadAuthCode) {
        showAuthAlert('Sign-in could not be completed. Please try signing in again.', 'error');
      }
      if (callbackError && window.history && typeof window.history.replaceState === 'function') {
        try {
          window.history.replaceState({}, document.title, window.location.pathname);
        } catch (_) {}
      }
    }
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

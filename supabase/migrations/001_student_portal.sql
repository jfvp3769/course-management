-- =============================================================================
-- Student-Facing Performance Dashboard Schema & Row-Level Security
-- =============================================================================

-- 1. Allowlisted faculty accounts (admin-seeded only; no client write access)
CREATE TABLE IF NOT EXISTS public.faculty_accounts (
  email text PRIMARY KEY,
  display_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT faculty_accounts_email_lowercase CHECK (email = lower(email))
);

ALTER TABLE public.faculty_accounts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.faculty_accounts FROM anon, authenticated;
GRANT SELECT ON public.faculty_accounts TO authenticated;

CREATE POLICY "Faculty can read own allowlist row"
  ON public.faculty_accounts
  FOR SELECT
  TO authenticated
  USING (
    email = lower((SELECT auth.jwt() ->> 'email'))
  );

-- Seed instructor allowlist
INSERT INTO public.faculty_accounts (email, display_name)
VALUES ('johnfrancis.pedroso@msugensan.edu.ph', 'Instructor')
ON CONFLICT (email) DO NOTHING;

-- 2. Published sections & anonymized aggregate stats
CREATE TABLE IF NOT EXISTS public.published_sections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  faculty_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  semester_key text NOT NULL,
  school_name text NOT NULL,
  school_logo text,
  course_code text NOT NULL,
  course_title text NOT NULL,
  section_name text NOT NULL,
  section_key text NOT NULL,
  color_theme text NOT NULL DEFAULT 'blue',
  grading_config jsonb NOT NULL,
  grading_scale jsonb NOT NULL,
  privacy_settings jsonb NOT NULL DEFAULT '{"showPercentile":true,"showExactRank":true,"showClassAvg":true,"minCohortSize":5}'::jsonb,
  section_stats jsonb NOT NULL,
  subject_stats jsonb,
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (faculty_user_id, semester_key, section_key)
);

CREATE INDEX IF NOT EXISTS idx_published_sections_faculty
  ON public.published_sections (faculty_user_id);

ALTER TABLE public.published_sections ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.published_sections FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.published_sections TO authenticated;

-- 3. Individual student performance records (strictly own-row readable)
CREATE TABLE IF NOT EXISTS public.student_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id uuid NOT NULL REFERENCES public.published_sections(id) ON DELETE CASCADE,
  faculty_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  student_id_number text NOT NULL,
  student_email text NOT NULL,
  first_name text NOT NULL,
  last_name text NOT NULL,
  status_override text,
  scores jsonb NOT NULL DEFAULT '{}'::jsonb,
  category_totals jsonb NOT NULL DEFAULT '{}'::jsonb,
  weighted_total numeric(6,2) NOT NULL DEFAULT 0,
  official_grade text NOT NULL,
  grade_status text NOT NULL,
  section_rank int,
  section_total int,
  section_percentile numeric(5,1),
  subject_rank int,
  subject_total int,
  subject_percentile numeric(5,1),
  activity_rankings jsonb NOT NULL DEFAULT '{}'::jsonb,
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (section_id, student_id_number),
  CONSTRAINT student_records_email_lowercase CHECK (student_email = lower(student_email))
);

CREATE INDEX IF NOT EXISTS idx_student_records_email
  ON public.student_records (student_email);
CREATE INDEX IF NOT EXISTS idx_student_records_section_id
  ON public.student_records (section_id);
CREATE INDEX IF NOT EXISTS idx_student_records_faculty
  ON public.student_records (faculty_user_id);

ALTER TABLE public.student_records ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.student_records FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.student_records TO authenticated;

-- =============================================================================
-- Row-Level Security Policies
-- =============================================================================

-- Faculty manage own published sections (gated by faculty_accounts)
CREATE POLICY "Faculty manage own published sections"
  ON public.published_sections
  FOR ALL
  TO authenticated
  USING (
    (SELECT auth.uid()) = faculty_user_id
    AND EXISTS (
      SELECT 1 FROM public.faculty_accounts fa
      WHERE fa.email = lower((SELECT auth.jwt() ->> 'email'))
    )
  )
  WITH CHECK (
    (SELECT auth.uid()) = faculty_user_id
    AND EXISTS (
      SELECT 1 FROM public.faculty_accounts fa
      WHERE fa.email = lower((SELECT auth.jwt() ->> 'email'))
    )
  );

-- Faculty manage own student records (gated by faculty_accounts)
CREATE POLICY "Faculty manage own student records"
  ON public.student_records
  FOR ALL
  TO authenticated
  USING (
    (SELECT auth.uid()) = faculty_user_id
    AND EXISTS (
      SELECT 1 FROM public.faculty_accounts fa
      WHERE fa.email = lower((SELECT auth.jwt() ->> 'email'))
    )
  )
  WITH CHECK (
    (SELECT auth.uid()) = faculty_user_id
    AND EXISTS (
      SELECT 1 FROM public.faculty_accounts fa
      WHERE fa.email = lower((SELECT auth.jwt() ->> 'email'))
    )
  );

-- Students read ONLY their own performance records
CREATE POLICY "Students read only own records"
  ON public.student_records
  FOR SELECT
  TO authenticated
  USING (
    student_email = lower((SELECT auth.jwt() ->> 'email'))
  );

-- Students read ONLY published sections in which they are enrolled
CREATE POLICY "Students read enrolled published sections"
  ON public.published_sections
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.student_records sr
      WHERE sr.section_id = published_sections.id
        AND sr.student_email = lower((SELECT auth.jwt() ->> 'email'))
    )
  );

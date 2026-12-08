-- =============================================================================
-- 006: Student Portal Access / View Tracking
-- =============================================================================
-- Tracks when each enrolled student successfully opens and loads their grades
-- on the Student Portal. Keyed by (section_id, student_email) referencing
-- published_sections(id) ON DELETE CASCADE so view history survives grade
-- republishes (which replace student_records rows inside publish_section_snapshot).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.student_portal_views (
  section_id      uuid NOT NULL REFERENCES public.published_sections(id) ON DELETE CASCADE,
  student_email   text NOT NULL CHECK (
    student_email = lower(student_email)
    AND student_email ~ '^[^\s@]+@msugensan\.edu\.ph$'
  ),
  first_viewed_at timestamptz NOT NULL DEFAULT now(),
  last_viewed_at  timestamptz NOT NULL DEFAULT now(),
  view_count      int NOT NULL DEFAULT 1 CHECK (view_count >= 1),
  PRIMARY KEY (section_id, student_email)
);

CREATE INDEX IF NOT EXISTS idx_student_portal_views_section_last
  ON public.student_portal_views (section_id, last_viewed_at DESC);

ALTER TABLE public.student_portal_views ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.student_portal_views FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.student_portal_views TO authenticated;

-- -----------------------------------------------------------------------------
-- Row-Level Security Policies
-- -----------------------------------------------------------------------------

DROP POLICY IF EXISTS "Faculty read own section portal views" ON public.student_portal_views;
DROP POLICY IF EXISTS "Students read own portal views" ON public.student_portal_views;
DROP POLICY IF EXISTS "Read own or owned section portal views" ON public.student_portal_views;
CREATE POLICY "Read own or owned section portal views"
  ON public.student_portal_views
  FOR SELECT
  TO authenticated
  USING (
    (
      (SELECT private.is_active_faculty())
      AND private.owns_published_section(section_id)
    )
    OR (
      (SELECT private.is_verified_institutional_user())
      AND student_email = lower(((SELECT auth.jwt()) ->> 'email'))
    )
  );

DROP POLICY IF EXISTS "Students insert own portal views" ON public.student_portal_views;
CREATE POLICY "Students insert own portal views"
  ON public.student_portal_views
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (SELECT private.is_verified_institutional_user())
    AND NOT (SELECT private.is_active_faculty())
    AND student_email = lower(((SELECT auth.jwt()) ->> 'email'))
    AND private.is_enrolled_in_section(section_id)
  );

DROP POLICY IF EXISTS "Students update own portal views" ON public.student_portal_views;
CREATE POLICY "Students update own portal views"
  ON public.student_portal_views
  FOR UPDATE
  TO authenticated
  USING (
    (SELECT private.is_verified_institutional_user())
    AND NOT (SELECT private.is_active_faculty())
    AND student_email = lower(((SELECT auth.jwt()) ->> 'email'))
    AND private.is_enrolled_in_section(section_id)
  )
  WITH CHECK (
    (SELECT private.is_verified_institutional_user())
    AND NOT (SELECT private.is_active_faculty())
    AND student_email = lower(((SELECT auth.jwt()) ->> 'email'))
    AND private.is_enrolled_in_section(section_id)
  );

-- -----------------------------------------------------------------------------
-- Atomic View Recording RPC (SECURITY INVOKER so RLS is always enforced)
-- -----------------------------------------------------------------------------
-- Records a student's successful dashboard load for their enrolled sections.
-- Silently no-ops for faculty accounts (Instructor Preview never pollutes stats).
-- Throttles view_count increments to once per 5 minutes while always refreshing
-- last_viewed_at.
CREATE OR REPLACE FUNCTION public.record_student_portal_view(
  p_section_ids uuid[]
)
RETURNS int
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid   uuid := (SELECT auth.uid());
  v_email text := lower(coalesce((SELECT auth.jwt() ->> 'email'), ''));
  v_now   timestamptz := now();
  v_count int := 0;
BEGIN
  IF v_uid IS NULL OR v_email = '' THEN
    RETURN 0;
  END IF;

  IF NOT private.is_verified_institutional_user() OR private.is_active_faculty() THEN
    RETURN 0;
  END IF;

  IF p_section_ids IS NULL OR array_length(p_section_ids, 1) IS NULL THEN
    RETURN 0;
  END IF;

  INSERT INTO public.student_portal_views (
    section_id,
    student_email,
    first_viewed_at,
    last_viewed_at,
    view_count
  )
  SELECT DISTINCT
    sr.section_id,
    v_email,
    v_now,
    v_now,
    1
  FROM public.student_records sr
  WHERE sr.student_email = v_email
    AND sr.section_id = ANY(p_section_ids)
  ON CONFLICT (section_id, student_email)
  DO UPDATE SET
    last_viewed_at = v_now,
    view_count = CASE
      WHEN v_now - public.student_portal_views.last_viewed_at >= interval '5 minutes'
        THEN public.student_portal_views.view_count + 1
      ELSE public.student_portal_views.view_count
    END;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.record_student_portal_view(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_student_portal_view(uuid[]) TO authenticated;

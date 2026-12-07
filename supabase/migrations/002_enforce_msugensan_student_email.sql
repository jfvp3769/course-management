-- =============================================================================
-- Enforce @msugensan.edu.ph Institutional Email Domain for Student Portal
-- =============================================================================

-- 1. Enforce @msugensan.edu.ph domain on all stored student performance records
ALTER TABLE public.student_records
  ADD CONSTRAINT student_records_email_domain
  CHECK (student_email ~ '^[^\s@]+@msugensan\.edu\.ph$');

-- 2. Tighten Student RLS policies to explicitly require @msugensan.edu.ph JWT email
ALTER POLICY "Students read only own records"
  ON public.student_records
  USING (
    lower((SELECT auth.jwt() ->> 'email')) ~ '^[^\s@]+@msugensan\.edu\.ph$'
    AND student_email = lower((SELECT auth.jwt() ->> 'email'))
  );

ALTER POLICY "Students read enrolled published sections"
  ON public.published_sections
  USING (
    lower((SELECT auth.jwt() ->> 'email')) ~ '^[^\s@]+@msugensan\.edu\.ph$'
    AND EXISTS (
      SELECT 1 FROM public.student_records sr
      WHERE sr.section_id = published_sections.id
        AND sr.student_email = lower((SELECT auth.jwt() ->> 'email'))
    )
  );

-- 3. Optional Supabase Auth "Before User Created" Hook function
--    Enable in Supabase Dashboard -> Authentication -> Hooks -> Before User Created
--    to also block non-@msugensan.edu.ph signups at the Auth server level.
CREATE OR REPLACE FUNCTION public.hook_restrict_msugensan_email(event jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  email text;
BEGIN
  email := lower(trim(coalesce(event->'user'->>'email', '')));

  IF email !~ '^[^\s@]+@msugensan\.edu\.ph$' THEN
    RETURN jsonb_build_object(
      'error', jsonb_build_object(
        'http_code', 403,
        'message', 'Only @msugensan.edu.ph institutional emails are allowed.'
      )
    );
  END IF;

  RETURN '{}'::jsonb;
END;
$$;

GRANT EXECUTE ON FUNCTION public.hook_restrict_msugensan_email(jsonb) TO supabase_auth_admin;
REVOKE EXECUTE ON FUNCTION public.hook_restrict_msugensan_email(jsonb) FROM authenticated, anon, public;

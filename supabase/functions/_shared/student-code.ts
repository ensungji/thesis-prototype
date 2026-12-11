// supabase/functions/_shared/student-code.ts
// How a learner appears in latency logs: never a real name.
// The code itself when full_name is one (B01, I03, TEST01), otherwise
// "S-" + the first 6 hex digits of the student id.
// Same rule as public.student_log_code() (migration 30).

const CODE_RE = /^[A-Z]{1,4}[0-9]{1,3}$/;

export function studentCode(id: string | null | undefined, fullName: string | null | undefined): string {
  const name = (fullName ?? "").trim().toUpperCase();
  if (CODE_RE.test(name)) return name;
  return id ? `S-${id.replace(/-/g, "").slice(0, 6)}` : "no learner";
}

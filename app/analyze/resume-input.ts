// A pasted résumé must omit resume_id. The API rejects explicit invalid IDs
// so a bad file selection can never silently switch to another source.
export function resumeInput(file: { id: string } | null, resumeText: string) {
  return file === null ? { resumeText } : { resume_id: file.id ?? null };
}

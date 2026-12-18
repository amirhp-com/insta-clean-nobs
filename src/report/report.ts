/** Self-contained HTML report of one run (or all runs when runId is undefined). */
export async function buildReportHtml(_runId?: string): Promise<string> {
  throw new Error('not implemented');
}

export async function buildReportCsv(_runId?: string): Promise<string> {
  throw new Error('not implemented');
}

export function downloadFile(name: string, content: string | Blob, mime = 'text/plain'): void {
  const blob = typeof content === 'string' ? new Blob([content], { type: mime }) : content;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

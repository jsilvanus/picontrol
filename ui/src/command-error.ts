/** The text shown when the gateway refuses a command, so that a refused press is never silent. */
export async function refusedCommandText(res: Response, what: string): Promise<string> {
  if (res.status === 401) return `${what}: sign in first`;
  if (res.status === 403) return `${what}: not allowed with this login`;
  let detail = "";
  try {
    const body = (await res.json()) as { error?: { message?: string } | string; message?: string };
    detail = typeof body.error === "string" ? body.error : (body.error?.message ?? body.message ?? "");
  } catch {
    // No JSON body: the status code is all there is.
  }
  return `${what} (${res.status}${detail ? `: ${detail}` : ""})`;
}

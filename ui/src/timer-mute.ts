// Mute time left for the timers page. Pure: takes the clock as an argument so it can be tested.

/** "2 h 05 min left", "40 min left", "3 d 1 h left"; "" when the mute has already ended or the time is unknown. */
export function muteLeftText(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "";
  const end = new Date(iso).getTime();
  if (!Number.isFinite(end)) return "";
  const minutes = Math.ceil((end - now) / 60000);
  if (minutes <= 0) return "";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return `${days} d ${hours} h left`;
  if (hours > 0) return `${hours} h ${String(mins).padStart(2, "0")} min left`;
  return `${mins} min left`;
}

export function indiaDateTime(date = new Date()) {
  return new Date(date.getTime() + 330 * 60_000).toISOString().slice(0, 19);
}

export function carrierTimestamp(value) {
  if (typeof value !== "string") return null;
  const timestamp = value.replace(" ", "T");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})?$/.test(timestamp))
    return null;
  const zoned = /(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp) ? timestamp : timestamp + "+05:30";
  const parsed = Date.parse(zoned);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

// Structural validation only. Never guess a foreign country code or use the forwarder.
export function sellerPhone(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 64) return null;
  const raw = value.trim();
  if (!/^\+?[0-9(][0-9() .-]*[0-9]$/.test(raw) ||
      /[()]/.test(raw.replace(/\([0-9]+\)/g, ""))) return null;
  const digits = raw.replace(/[ ().-]/g, "");
  const explicit = /^(\+|00)/.test(digits);
  let n = digits.replace(/^(\+|00)/, "");
  if (!explicit && /^0[1-9]/.test(n)) n = "92" + n.slice(1);
  if (!explicit && !n.startsWith("92")) return null;
  if (!/^[1-9][0-9]{7,14}$/.test(n) || /^([0-9])\1+$/.test(n)) return null;
  if (n.startsWith("92") && !/^92(?:3[0-9]{9}|[124-9][0-9]{8,9})$/.test(n)) return null;
  if (n.startsWith("1") && !/^1[2-9][0-9]{2}[2-9][0-9]{6}$/.test(n)) return null;
  return "+" + n;
}

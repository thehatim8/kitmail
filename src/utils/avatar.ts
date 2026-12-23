const AVATAR_PALETTE = [
  "#3B6EA5",
  "#2F7D6D",
  "#8A5A9E",
  "#B5653B",
  "#4C7A3F",
  "#A24B5B",
  "#4A6B82",
  "#7C6F3F",
  "#5D5B9B",
  "#2D7A8A",
];

export function getInitials(name?: string, email?: string): string {
  const source = (name || email || "?").trim();
  const clean = source.replace(/["<>]/g, "").trim();
  if (!clean) return "?";
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

export function getAvatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length];
}

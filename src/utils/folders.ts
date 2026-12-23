import type { Folder } from "../types";

const STANDARD_ROLES = ["inbox", "drafts", "sent", "junk", "trash", "archive"] as const;

export function deduplicateFolders(folders: Folder[]): {
  primary: Folder[];
  moreFolders: Folder[];
} {
  const primary: Folder[] = [];
  const moreFolders: Folder[] = [];

  const score = (f: Folder): number => {
    const su = f.isSpecialUse ? 1000000 : 0;
    const hasMsgs = f.totalCount > 0 ? 100000 : 0;
    const inboxPrefix = f.remoteName.toUpperCase().startsWith("INBOX.") ? 10000 : 0;
    return su + hasMsgs + inboxPrefix + Math.min(f.totalCount, 9999);
  };

  for (const role of STANDARD_ROLES) {
    const group = folders.filter((f) => f.role === role);
    if (group.length === 0) continue;
    group.sort((a, b) => score(b) - score(a));
    primary.push(group[0]);
    for (let i = 1; i < group.length; i++) {
      // Hide empty duplicate alias folders; keep non-empty ones under "More Folders"
      if (group[i].totalCount > 0) {
        moreFolders.push(group[i]);
      }
    }
  }

  for (const f of folders) {
    if (!STANDARD_ROLES.includes(f.role as (typeof STANDARD_ROLES)[number])) {
      moreFolders.push(f);
    }
  }

  return { primary, moreFolders };
}

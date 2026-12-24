interface Named {
  name: string;
  comment?: string | null;
}

const signature = (name: string) => ` · ${name} by lodesong`;

export const signed = (description: string, name: string): string => `${description}${signature(name)}`;

/** Renaming a playlist breaks its signature: from then on it is the person's, and lodesong leaves it alone. */
export const isOurs = (playlist: Named): boolean => Boolean(playlist.comment?.endsWith(signature(playlist.name)));

export const describe = (playlist: Named): string =>
  isOurs(playlist) ? (playlist.comment ?? "").slice(0, -signature(playlist.name).length) : (playlist.comment ?? "");

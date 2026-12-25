interface Named {
  name: string;
  comment?: string | null;
}

const signature = (name: string) => ` · ${name} by lodesong`;

export const signed = (description: string, name: string): string => `${description}${signature(name)}`;

/** Renaming a playlist breaks its signature: from then on it is the person's, and lodesong leaves it alone. */
export const isOurs = (playlist: Named): boolean => Boolean(playlist.comment?.endsWith(signature(playlist.name)));

/** The name of a playlist lodesong has not finished making. Unique, so a retry never mistakes a person's playlist for it. */
export const pendingName = (): string => `lodesong is making this ${crypto.randomUUID()}`;

export const isPending = (playlist: Named): boolean => !playlist.comment && /^lodesong is making this [0-9a-f-]{36}$/.test(playlist.name);

export const describe = (playlist: Named): string =>
  isOurs(playlist) ? (playlist.comment ?? "").slice(0, -signature(playlist.name).length) : (playlist.comment ?? "");

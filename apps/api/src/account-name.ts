/** Navidrome treats `Alice` and `alice` as one login, so anything keyed by account must too. */
export const accountName = (user: string): string => user.trim().toLowerCase();

/** `server:user`, and a user name can hold a colon. */
export const splitAccount = (account: string): [string, string] => {
  const at = account.indexOf(":");
  return [account.slice(0, at), account.slice(at + 1)];
};

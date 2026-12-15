/**
 * Browser storage can throw when access is blocked or quota is exhausted.
 * Callers decide whether to ignore, retry or surface those errors.
 */
export const browserStorage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: (key) => window.localStorage.removeItem(key),
};

export const browserSessionStorage: Pick<Storage, "getItem" | "setItem"> = {
  getItem: (key) => window.sessionStorage.getItem(key),
  setItem: (key, value) => window.sessionStorage.setItem(key, value),
};

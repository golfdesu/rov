let activeLocks = 0;
let savedOverflow = "";

/** Keep body scrolling disabled until the last overlay releases its lock. */
export function acquireBodyScrollLock(): () => void {
  if (activeLocks === 0) {
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  activeLocks += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeLocks -= 1;
    if (activeLocks === 0) document.body.style.overflow = savedOverflow;
  };
}

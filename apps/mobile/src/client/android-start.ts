import * as splash from 'expo-splash-screen';

// The platform splash and the first native view share the same mark. A fade can expose
// the empty window in between, before the RN scene is committed.
let released = false;
const deadline = setTimeout(show, 2_000);
splash.setOptions({ duration: 0 });
void splash.preventAutoHideAsync().catch(show);

export function show() {
  if (released) return;
  released = true;
  clearTimeout(deadline);
  splash.hide();
}

export function warm(client: { warm?(): void } | null) {
  try {
    client?.warm?.();
  } catch {
    // A failed optimization must never hold the system splash over an alert.
    show();
  }
}

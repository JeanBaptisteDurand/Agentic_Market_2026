// État partagé hors React : la planche active, l'humeur du phoque, les lignes d'eau à agiter.
type Mood = "kind" | "evil";
type Listener = () => void;

export const state = {
  active: "welcome",
  mood: "kind" as Mood,
  demoOpen: false,
  saw: 0, // 0 : ligne d'eau calme, 1 : scie
  ripples: [] as { x: number; y: number; t0: number; amp: number }[],
  sealX: 0,
  sealY: -999,
  sealR: 100,
  pixelEvil: 0, // 0 : ondes rondes, 1 : formes anguleuses (piège)
  sealSpeed: 0,
};
const listeners = new Set<Listener>();
export const subscribe = (fn: Listener) => { listeners.add(fn); return () => listeners.delete(fn); };
export const emit = () => listeners.forEach((fn) => fn());

export function ripple(xScreen: number, yScreen: number, amp = 4) {
  state.ripples.push({ x: xScreen, y: yScreen, t0: performance.now(), amp });
  if (state.ripples.length > 6) state.ripples.shift();
}

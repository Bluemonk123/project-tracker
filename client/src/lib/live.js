// Live timers without reading the computer's clock against the server's: each timer object from the server carries
// run_seconds (its running stretch so far, on the server's clock). We note when that object first reached the page
// and count on from there, so a computer clock that is fast or slow never shows wrong or negative time.
const seen = new WeakMap();
const receivedAt = (obj) => { if (!seen.has(obj)) seen.set(obj, Date.now()); return seen.get(obj); };

// seconds in the running stretch right now (0 when not running)
export function liveRun(t) {
  if (!t || t.state !== 'running') return 0;
  const secs = Math.max(0, (Number(t.run_seconds) || 0) + (Date.now() - receivedAt(t)) / 1000);
  // never past the day cut-off (10 PM IST): the server pauses the timer there
  return t.run_limit != null ? Math.min(secs, t.run_limit) : secs;
}
// total seconds on the timer right now: finished stretches + the running one
export const liveSeconds = (t) => (t ? (Number(t.seconds) || 0) + liveRun(t) : 0);

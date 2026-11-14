// Self-test helpers (Batch OG-7-05). Pure; the screen is in selftest_view.js.

export const MIN_FPS = 50;
export const TEST_NAMES = Object.freeze(['Playback', 'Scroll', 'Region', 'Remote', 'Cast']);
const KEYS = Object.freeze(['playback', 'scroll', 'region', 'remote', 'cast']);
const STATUSES = ['pass', 'fail', 'not run'];

function fail(code, detail) {
  return new Error(`${code}: ${detail}`);
}

export function fpsFromFrames(frameTimesMs) {
  if (!Array.isArray(frameTimesMs) || frameTimesMs.length < 10) throw fail('OG_TOO_FEW_FRAMES', 'need at least 10 frames');
  if (frameTimesMs.some((t) => typeof t !== 'number' || !Number.isFinite(t))) throw fail('OG_BAD_FRAMES', 'frame times must be numbers');
  const span = frameTimesMs[frameTimesMs.length - 1] - frameTimesMs[0];
  if (span <= 0) throw fail('OG_BAD_FRAMES', 'frame times must increase');
  const raw = ((frameTimesMs.length - 1) / span) * 1000;
  return { fps: Math.round(raw * 10) / 10, ok: raw >= MIN_FPS };
}

export function testChecklist(results) {
  if (results !== undefined && results !== null && (typeof results !== 'object' || Array.isArray(results))) {
    throw fail('OG_BAD_RESULT', 'results must be an object');
  }
  const given = results || {};
  return KEYS.map((key, i) => {
    const r = given[key];
    if (r === undefined || r === null) return { name: TEST_NAMES[i], status: 'not run', detail: '' };
    if (typeof r !== 'object' || !STATUSES.includes(r.status)) throw fail('OG_BAD_RESULT', `${key} needs a status of pass, fail or not run`);
    return { name: TEST_NAMES[i], status: r.status, detail: typeof r.detail === 'string' ? r.detail : '' };
  });
}

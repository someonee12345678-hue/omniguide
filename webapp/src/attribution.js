// Source names shown to the viewer (Batch OG-11-01, OG-11-02). Names as text only, never company logos.
// Pure logic: no DOM, no network, no globals.

const LABELS = Object.freeze({
  samsung: 'Samsung TV Plus',
  roku: 'The Roku Channel',
  lg: 'LG Channels',
  google_tv: 'Google TV',
  tcl: 'TCLtv+',
  vizio: 'VIZIO WatchFree+',
  vidaa: 'VIDAA Channels',
  amazon: 'Amazon Fire TV',
});

function fail(code, detail) {
  return new Error(detail === undefined ? code : `${code}: ${detail}`);
}

// OG-11-01
export function sourceLabel(source) {
  if (typeof source !== 'string' || !Object.prototype.hasOwnProperty.call(LABELS, source)) {
    throw fail('OG_BAD_SOURCE', String(source));
  }
  return LABELS[source];
}

// OG-11-02: "Stream from <label>", or "Opened in LG Channels" for a launch_lg_channels plan.
export function attributionText(plan) {
  if (plan === null || typeof plan !== 'object') throw fail('OG_BAD_SOURCE', 'plan');
  if (plan.kind === 'launch_lg_channels') return `Opened in ${sourceLabel('lg')}`;
  return `Stream from ${sourceLabel(plan.source)}`;
}

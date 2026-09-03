/* Shot list for the visual probe — deterministic repro scenes + live mode. */
export default [
  { name: '01-daylight',      q: '?repro=1&scene=daylight&frame=48&seed=1337',      wait: 20000 },
  { name: '02-golden-hour',   q: '?repro=1&scene=golden-hour&frame=48&seed=1337',   wait: 20000 },
  { name: '03-sunset',        q: '?repro=1&scene=sunset&frame=48&seed=1337',        wait: 20000 },
  { name: '04-sunrise',       q: '?repro=1&scene=sunrise&frame=48&seed=1337',       wait: 20000 },
  { name: '05-night',         q: '?repro=1&scene=night&frame=48&seed=1337',         wait: 24000 },
  { name: '06-shore',         q: '?repro=1&scene=shore&frame=48&seed=1337',         wait: 22000 },
  { name: '07-underwater',    q: '?repro=1&scene=underwater&frame=48&seed=1337',    wait: 22000 },
  { name: '08-storm',         q: '?repro=1&scene=storm&frame=48&seed=1337',         wait: 22000 },
  { name: '09-overcast',      q: '?repro=1&scene=overcast&frame=48&seed=1337',      wait: 20000 },
  { name: '10-live-default',  q: '',                                                wait: 16000 },
];

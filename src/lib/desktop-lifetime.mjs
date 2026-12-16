// A service started for one desktop window lives until that process exits.
// A browser opening the same app takes over the service until explicit stop.
// There is deliberately no HTTP shutdown endpoint and no signal is sent.
function ownerAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

export function followDesktop(server, value, { alive = ownerAlive, interval = 750 } = {}) {
  if (!/^[1-9]\d{0,9}$/.test(value || '') || Number(value) > 2147483647) return;
  const detach = () => {
    clearInterval(timer);
    server.off('request', onRequest);
    server.off('close', detach);
  };
  function onRequest(req, res) {
    if (req.method !== 'GET' || !['/', '/index.html'].includes(req.url.split('?')[0])) return;
    if (/\bLocalNotesDesktop\/1\b/.test(req.headers['user-agent'] || '')) return;
    res.once('finish', () => { if (res.statusCode === 200) detach(); });
  }
  const timer = setInterval(() => {
    if (!alive(Number(value))) {
      detach();
      // Node's close waits for pending writes and completes existing requests.
      server.close();
    }
  }, interval);
  timer.unref();
  server.on('request', onRequest);
  server.once('close', detach);
  return detach;
}

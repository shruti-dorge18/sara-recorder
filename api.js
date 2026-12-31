// Talks to the Google Apps Script backend.
(function () {
  "use strict";
  // Apps Script cannot answer CORS preflight requests, so this must stay a
  // "simple" request: POST, text/plain, no custom headers. For the same reason
  // do not swap in XMLHttpRequest upload progress events: they force a preflight.
  async function call(payload, timeoutMs) {
    const url = window.SARA_API_URL;
    if (!url) throw Object.assign(new Error("This site is not connected to its storage yet."), { code: "setup" });
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), timeoutMs || 60000);
    let text;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(payload),
        credentials: "omit",
        signal: stop.signal,
      });
      text = await res.text();
    } catch (e) {
      throw Object.assign(new Error("Could not reach the storage. Check your internet connection."), { code: "network" });
    } finally {
      clearTimeout(timer);
    }
    let data;
    try { data = JSON.parse(text); } catch (e) {
      throw Object.assign(new Error("The storage gave an unexpected answer."), { code: "network" });
    }
    if (!data.ok) throw Object.assign(new Error(data.error || "The storage refused the request."), { code: data.code || "refused" });
    return data;
  }
  window.SaraApi = { call };
})();

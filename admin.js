// The admin key is typed in by the administrator, kept only in memory, and
// checked by the backend on every request. It is never stored in this site.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  let key = "";
  let next = null;
  let view = 0; // changes whenever another list is opened, so late answers are dropped
  const player = new Audio();
  const call = (data) => window.SaraApi.call(Object.assign({ key }, data));
  const category = () => document.querySelector("input[name=category]:checked").value;

  function say(text, tone) {
    $("status").textContent = text;
    $("status").className = "status" + (tone ? " " + tone : "");
  }

  async function load(more) {
    const mine = more ? view : ++view;
    if (!more) { $("clips").replaceChildren(); $("clips").hidden = true; }
    $("more").hidden = true;
    say("Loading…");
    const data = await call({ action: "list", category: category(), next: more ? next : null });
    if (mine !== view) return;
    next = data.next;
    data.files.forEach((f) => $("clips").append(row(f)));
    $("clips").hidden = !$("clips").children.length;
    $("more").hidden = !next;
    count();
  }
  function count() {
    const n = $("clips").children.length;
    $("clips").hidden = !n;
    say(n ? "Showing " + n + (n === 1 ? " clip." : " clips.") : "No clips here yet.");
  }

  function button(text, label) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.setAttribute("aria-label", label);
    return b;
  }

  function row(f) {
    const li = document.createElement("li");
    li.dataset.id = f.id;
    const what = document.createElement("div");
    what.className = "what";
    const name = document.createElement("b");
    name.textContent = f.name;
    const small = document.createElement("small");
    small.textContent = new Date(f.created).toLocaleString() + (f.speaker ? " · speaker " + f.speaker : "");
    what.append(name, small);

    const play = button("Play", "Play " + f.name);
    play.addEventListener("click", async () => {
      play.disabled = true;
      try {
        if (!li.dataset.src) li.dataset.src = "data:audio/wav;base64," + (await call({ action: "audio", id: f.id })).wav;
        player.src = li.dataset.src;
        await player.play();
      } catch (e) {
        // iPhones may refuse to start sound after a download; the second tap works.
        say(e.name === "NotAllowedError" ? "Loaded. Tap Play again to listen." : e.message, e.name === "NotAllowedError" ? "" : "bad");
      }
      play.disabled = false;
    });

    const del = button("Delete", "Delete " + f.name);
    del.className = "danger";
    let sure = false;
    let timer;
    const reset = () => { sure = false; del.textContent = "Delete"; del.className = "danger"; };
    del.addEventListener("click", async () => {
      if (!sure) {
        sure = true;
        del.textContent = "Tap again to delete";
        del.className = "sure";
        timer = setTimeout(reset, 4000);
        return;
      }
      clearTimeout(timer);
      del.disabled = true;
      del.textContent = "Deleting…";
      try {
        const { name, moved } = await call({ action: "delete", id: f.id });
        li.remove();
        count();
        if (moved) {
          const other = Array.from($("clips").children).find((x) => x.dataset.id === moved.id);
          if (other) other.rename(moved.name);
        }
        say("Deleted " + name + "." + (moved ? " " + moved.from + " is now " + moved.name + ", so no number is skipped." : ""), "good");
      } catch (e) {
        say(f.name + " was not deleted. " + e.message, "bad");
        reset();
        del.disabled = false;
      }
    });
    li.rename = (to) => {
      f.name = name.textContent = to;
      play.setAttribute("aria-label", "Play " + to);
      del.setAttribute("aria-label", "Delete " + to);
    };
    li.append(what, play, del);
    return li;
  }

  const guard = (work) => work.catch((e) => say(e.message, "bad"));

  $("login").addEventListener("submit", async (e) => {
    e.preventDefault();
    key = $("key").value.trim();
    $("enter").disabled = true;
    try {
      await load(false);
      $("login").hidden = true;
      $("panel").hidden = false;
      $("key").value = "";
    } catch (err) {
      key = "";
      say(err.message, "bad");
    }
    $("enter").disabled = false;
  });
  $("types").addEventListener("change", () => guard(load(false)));
  $("more").addEventListener("click", () => guard(load(true).catch((e) => { $("more").hidden = false; throw e; })));

  $("csv").addEventListener("click", () => guard((async () => {
    $("csv").disabled = true;
    try {
      const lines = ["file,category,speaker,uploaded"];
      for (const c of ["keyword", "noise", "unknown"]) {
        let token = null;
        do {
          say("Collecting the list (" + (lines.length - 1) + " clips so far)…");
          const page = await call({ action: "list", category: c, next: token });
          // Quoting plus the leading apostrophe stops a renamed file from running as a spreadsheet formula.
          page.files.forEach((f) => lines.push([f.name, c, f.speaker, f.created]
            .map((x) => '"' + String(x).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""') + '"').join(",")));
          token = page.next;
        } while (token);
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([lines.join("\r\n") + "\r\n"], { type: "text/csv" }));
      a.download = "sara-recordings.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      say("Downloaded a list of " + (lines.length - 1) + " clips.", "good");
    } finally {
      $("csv").disabled = false;
    }
  })()));
})();

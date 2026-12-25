// TV mode (M7, #20-#23, #83): the family's day on the LG TV, driven by the remote.
// Plain ES2017 (no ?. or ??): older webOS browsers are Chromium 68.
(function () {
  "use strict";
  var TOKEN_KEY = "openbaya.token";
  var REFRESH_MS = 5 * 60 * 1000;
  // Remote keys: arrows, OK (Enter), and Back (461 on LG webOS; Escape/Backspace in browsers).
  var KEY = { left: 37, up: 38, right: 39, down: 40, ok: 13, back: 461, esc: 27, bksp: 8 };
  var VIEWS = [
    { id: "today", label: "Today" },
    { id: "tomorrow", label: "Tomorrow" },
    { id: "week", label: "Week" },
    { id: "coming", label: "Coming up" },
    { id: "library", label: "Library" },
  ];
  var tz = undefined;
  var twelve = true;
  var people = {};
  function hm(d) {
    return fmt(
      {
        hour: twelve ? "numeric" : "2-digit",
        minute: "2-digit",
        hourCycle: twelve ? "h12" : "h23",
      },
      d,
    ).replace(/\s?([ap])\.?m\.?$/i, function (_, x) {
      return " " + x.toLowerCase() + "m";
    });
  }
  // From 5 pm the TV opens on tomorrow, and from midnight on today again.
  function viewForNow() {
    return Number(fmt({ hour: "2-digit", hourCycle: "h23" })) >= 17 ? "tomorrow" : "today";
  }
  var view = viewForNow();
  var viewed = view; // what the time of day last chose
  var lastLoaded = 0;
  // A guest TV (say, in a holiday rental) shows nothing of the family: it waits for what a
  // phone sends it, until its key runs out.
  var guest = false;
  var guestUntil = null;

  var $ = function (id) {
    return document.getElementById(id);
  };
  function named(e) {
    return e.turns != null ? e.title + " (turns " + e.turns + ")" : e.title;
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function token() {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch (e) {
      return null;
    }
  }

  function api(method, path, body) {
    var headers = {};
    if (token()) headers.authorization = "Bearer " + token();
    if (body !== undefined) headers["content-type"] = "application/json";
    return fetch("/api/v0/" + path, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(function (res) {
      if (res.status === 401 && token()) {
        localStorage.removeItem(TOKEN_KEY);
        location.reload();
      }
      return res
        .json()
        .catch(function () {
          return null;
        })
        .then(function (data) {
          return { status: res.status, ok: res.ok, data: data };
        });
    });
  }

  // ---- Clock ----
  function fmt(opts, d) {
    var o = {};
    for (var k in opts) o[k] = opts[k];
    if (tz) o.timeZone = tz;
    return new Intl.DateTimeFormat("en-GB", o).format(d || new Date());
  }
  function tick() {
    $("clock").innerHTML = esc(hm()).replace(/ ([ap]m)$/, " <small>$1</small>");
    $("date").textContent = fmt({ weekday: "long", day: "numeric", month: "long" });
  }
  function timeOf(iso) {
    return hm(new Date(iso));
  }
  function dayName(date, style) {
    return new Intl.DateTimeFormat("en-GB", {
      weekday: style || "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(new Date(date + "T00:00:00Z"));
  }

  // ---- Pairing (#23): code on the TV, confirmed on a phone ----
  var pairTimer = null;

  var colours = {};
  function keepPeople(list) {
    people = {};
    (list || []).forEach(function (p) {
      people[p.id] = p.display_name;
      colours[p.id] = p.colour;
    });
  }

  /** Who an event is for: "Alex", or "Alex & Sam" when it is for several. */
  function forText(e) {
    var ids = e.for_ids && e.for_ids.length ? e.for_ids : e.owner ? [e.owner.id] : [];
    var names = ids
      .map(function (id) {
        return people[id] || (e.owner && e.owner.id === id ? e.owner.display_name : "");
      })
      .filter(Boolean);
    if (names.length < 2) return names[0] || "";
    return names.slice(0, -1).join(", ") + " & " + names[names.length - 1];
  }
  function showPairing() {
    $("views").innerHTML = "";
    var again = function () {
      $("main").innerHTML = '<div class="pair"><p>Couldn\'t reach the hub. Trying again…</p></div>';
      pairTimer = setTimeout(showPairing, 15000);
    };
    api("POST", "pair/tv").then(function (r) {
      if (!r.ok) return again();
      var p = r.data;
      $("main").innerHTML =
        '<div class="pair"><h1>Add this TV to your family</h1>' +
        "<p>On a phone with OpenBaya: Family, then Add a TV, and enter</p>" +
        '<div class="code">' +
        esc(p.code) +
        "</div>" +
        "<p>The code changes every 3 minutes.</p></div>";
      var poll = function () {
        api("POST", "pair/tv/poll", { id: p.id, secret: p.secret }).then(
          function (res) {
            if (res.status === 200 && res.data && res.data.token) {
              localStorage.setItem(TOKEN_KEY, res.data.token);
              start();
            } else if (res.status === 202) pairTimer = setTimeout(poll, 3000);
            else showPairing(); // expired or gone: show a fresh code
          },
          function () {
            pairTimer = setTimeout(poll, 10000);
          },
        );
      };
      pairTimer = setTimeout(poll, 3000);
    }, again);
  }

  // ---- Views ----
  // Today's timed events: done, on now, or the next to start.
  var statuses = {};
  function markStatuses(events) {
    statuses = {};
    var now = Date.now();
    var next = Infinity;
    events.forEach(function (e) {
      if (e.all_day) return;
      var s = Date.parse(e.starts_at);
      var end = e.ends_at ? Date.parse(e.ends_at) : s + 3600e3;
      if (end <= now) statuses[e.id + e.starts_at] = "past";
      else if (s <= now) statuses[e.id + e.starts_at] = "now";
      else if (s < next) next = s;
    });
    events.forEach(function (e) {
      if (!e.all_day && Date.parse(e.starts_at) === next) statuses[e.id + e.starts_at] = "next";
    });
  }
  function dotsFor(e) {
    var ids = e.for_ids && e.for_ids.length ? e.for_ids : e.owner ? [e.owner.id] : [];
    var out = ids
      .map(function (id) {
        var c = colours[id] || (e.owner && e.owner.id === id ? e.owner.colour : "");
        return c ? '<span class="dot" style="background:' + esc(c) + '"></span>' : "";
      })
      .join("");
    return out || '<span class="dot"></span>';
  }
  function eventRow(e) {
    var st = statuses[e.id + e.starts_at];
    return (
      "<li" +
      (st ? ' class="is-' + st + '"' : "") +
      '><span class="time">' +
      (st ? '<b class="status">' + { past: "Done", now: "Now", next: "Next" }[st] + "</b>" : "") +
      (e.all_day ? "All day" : esc(timeOf(e.starts_at))) +
      "</span>" +
      '<span class="dots">' +
      dotsFor(e) +
      "</span>" +
      '<span class="what">' +
      esc(named(e)) +
      details(e) +
      "</span>" +
      (forText(e) ? '<span class="who">' + esc(forText(e)) + "</span>" : "") +
      "</li>"
    );
  }
  // The second line under an event: where, until when, and the first line of its notes.
  function details(e) {
    var bits = [];
    if (e.location) bits.push("📍 " + esc(e.location));
    if (!e.all_day && e.ends_at) bits.push("until " + esc(timeOf(e.ends_at)));
    var note = (e.notes || "").split("\n")[0];
    if (note) bits.push(esc(note.length > 60 ? note.slice(0, 57) + "…" : note));
    return bits.length ? '<span class="sub">' + bits.join(" · ") + "</span>" : "";
  }
  function choreRow(c) {
    var colour = c.assignee ? c.assignee.colour : "#556";
    return (
      '<li><span class="dot" style="background:' +
      esc(colour) +
      '"></span>' +
      '<span class="what">' +
      esc(c.title) +
      "</span>" +
      (c.assignee ? '<span class="who">' + esc(c.assignee.display_name) + "</span>" : "") +
      "</li>"
    );
  }
  var SLOTS = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snacks" };
  function mealRow(m) {
    return (
      '<li><span class="time">' +
      esc(SLOTS[m.slot] || m.slot) +
      '</span><span class="what">' +
      esc(m.dish) +
      "</span></li>"
    );
  }
  function list(title, items, row, empty) {
    if (!items.length && !empty) return "";
    return (
      "<h2>" +
      esc(title) +
      "</h2>" +
      (items.length
        ? "<ul>" + items.map(row).join("") + "</ul>"
        : '<p class="empty">' + esc(empty) + "</p>")
    );
  }

  function spentLine(s) {
    var text;
    try {
      text = new Intl.NumberFormat(undefined, { style: "currency", currency: s.currency }).format(
        s.minor / 100,
      );
    } catch (e) {
      text = (s.minor / 100).toFixed(2) + " " + s.currency;
    }
    return '<h2>Spent this month</h2><p class="spent">' + esc(text) + "</p>";
  }

  function briefView(kind) {
    var extra =
      kind === "morning"
        ? Promise.all([
            api("GET", "brief/evening").catch(function () {
              return null;
            }),
            api("GET", "coming-up").catch(function () {
              return null;
            }),
            // Money's one line, only when an adult has turned it on.
            api("GET", "money/tv").catch(function () {
              return null;
            }),
          ])
        : Promise.resolve([null, null, null]);
    return Promise.all([api("GET", "brief/" + kind), extra]).then(function (all) {
      var r = all[0];
      var tomorrow = all[1][0] && all[1][0].data;
      var coming = all[1][1] && all[1][1].data;
      var spent = all[1][2] && all[1][2].data;
      var b = r.data;
      var bins = b.events.filter(function (e) {
        return e.kind === "bin";
      });
      var events = b.events.filter(function (e) {
        return e.kind !== "bin";
      });
      var when = kind === "morning" ? "today" : "tomorrow";
      if (kind === "morning") markStatuses(events);
      else statuses = {};
      return (
        '<div class="col wide">' +
        list(
          kind === "morning" ? "Today" : "Tomorrow, " + dayName(b.date, "long"),
          events,
          eventRow,
          "Nothing in the calendar " + when + ".",
        ) +
        (tomorrow
          ? list(
              "Tomorrow",
              tomorrow.events.filter(function (e) {
                return e.kind !== "bin";
              }),
              eventRow,
              "Nothing in the calendar tomorrow.",
            )
          : "") +
        (coming && coming.items.length
          ? list(
              "Coming up",
              coming.items
                .filter(function (it) {
                  return it.days > 1;
                })
                .slice(0, 5),
              comingRow,
              "",
            )
          : "") +
        "</div>" +
        '<div class="col">' +
        (bins.length ? list("Bins", bins, eventRow, "") : "") +
        list("Meals", b.meals, mealRow, "No meals planned.") +
        list("Chores", b.chores.slice(0, 10), choreRow, "No chores due.") +
        (spent && spent.show ? spentLine(spent.spent) : "") +
        "</div>"
      );
    });
  }

  function weekView() {
    return api("GET", "agenda?days=7").then(function (r) {
      var days = r.data.days;
      return (
        '<div class="days">' +
        days
          .map(function (d, i) {
            // The school menu stays on phones, under its own kind; packed lunches show.
            d.events = d.events.filter(function (e) {
              return e.kind !== "lunch";
            });
            var dinner = d.meals.filter(function (m) {
              return m.slot === "dinner";
            })[0];
            return (
              '<div class="day' +
              (i === 0 ? " today" : "") +
              '"><h3>' +
              esc(i === 0 ? "Today" : dayName(d.date)) +
              "</h3>" +
              (d.events.length
                ? d.events
                    .slice(0, 6)
                    .map(function (e) {
                      return (
                        '<p style="border-left-color:' +
                        esc(e.owner ? e.owner.colour : "transparent") +
                        '">' +
                        (e.all_day ? "" : "<small>" + esc(timeOf(e.starts_at)) + "</small>") +
                        esc(named(e)) +
                        (e.location ? '<small class="where">' + esc(e.location) + "</small>" : "") +
                        "</p>"
                      );
                    })
                    .join("")
                : '<p class="empty">Free</p>') +
              (dinner ? "<p><small>Dinner</small>" + esc(dinner.dish) + "</p>" : "") +
              "</div>"
            );
          })
          .join("") +
        "</div>"
      );
    });
  }

  function comingView() {
    return api("GET", "coming-up").then(function (r) {
      var items = r.data.items.slice(0, 10);
      return (
        '<div class="col wide">' +
        list("Coming up", items, comingRow, "Nothing coming up.") +
        "</div>"
      );
    });
  }

  function comingRow(it) {
    return (
      '<li><span class="time">' +
      esc(it.days === 1 ? "Tomorrow" : "In " + it.days + " days") +
      "</span>" +
      '<span class="what">' +
      esc(named(it.event)) +
      "</span>" +
      (it.prep.total
        ? '<span class="who">' + it.prep.done + "/" + it.prep.total + " ready</span>"
        : "") +
      "</li>"
    );
  }

  var loads = 0;
  function load() {
    var mine = ++loads; // a slower, older page never draws over the one picked since
    var work = guest
      ? Promise.resolve(guestView())
      : view === "today"
        ? briefView("morning")
        : view === "tomorrow"
          ? briefView("evening")
          : view === "week"
            ? weekView()
            : view === "library"
              ? libraryView()
              : comingView();
    return work.then(
      function (html) {
        if (mine !== loads) return;
        $("main").innerHTML = html;
        lastLoaded = Date.now();
      },
      function () {
        if (mine !== loads) return;
        // Keep what's on screen; say it may be out of date.
        if (!$("main").querySelector(".stale"))
          $("main").insertAdjacentHTML(
            "beforeend",
            '<p class="stale">Offline: showing the last update</p>',
          );
      },
    );
  }

  function drawViews() {
    $("views").innerHTML =
      VIEWS.map(function (v) {
        return (
          '<button data-view="' +
          v.id +
          '" aria-current="' +
          (v.id === view) +
          '"><span class="num">' +
          (VIEWS.indexOf(v) + 1) +
          "</span> " +
          v.label +
          "</button>"
        );
      }).join("") + '<button data-refresh="1"><span class="num">0</span> Refresh</button>';
  }
  function go(id, focus) {
    view = id;
    drawViews();
    if (focus !== false) {
      var b = document.querySelector('[data-view="' + id + '"]');
      if (b) b.focus();
    }
    load();
  }

  function guestView() {
    var until = guestUntil ? new Date(guestUntil) : null;
    return (
      '<section class="guest-wait"><div class="guest-mark" aria-hidden="true">📺</div>' +
      "<h1>Ready to show</h1><p>Send something from the Library on your phone: tap it, pick this TV, then Show on TV.</p>" +
      (until
        ? '<p class="muted">This TV is a guest until ' +
          esc(
            until.toLocaleString("en-GB", {
              weekday: "short",
              day: "numeric",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
              timeZone: tz,
            }),
          ) +
          ". Then it forgets this family.</p>"
        : "") +
      "</section>"
    );
  }

  function start() {
    if (pairTimer) clearTimeout(pairTimer);
    // The TV can be up before the internet is, after a power cut: keep trying.
    var again = function () {
      if (!$("main").innerHTML)
        $("main").innerHTML =
          '<div class="pair"><p>Couldn\'t reach the hub. Trying again…</p></div>';
      pairTimer = setTimeout(start, 10000);
    };
    api("GET", "household").then(function (r) {
      if (r.status === 401) return; // removed from the family: it's already starting again
      if (!r.ok || !r.data) return again();
      if (r.ok && r.data && r.data.timezone) tz = r.data.timezone;
      if (r.ok && r.data) twelve = r.data.clock !== "24h";
      if (r.ok && r.data) keepPeople(r.data.people);
      if (r.ok && r.data && r.data.tv_theme)
        document.documentElement.setAttribute("data-theme", r.data.tv_theme);
      guest = Boolean(r.ok && r.data && r.data.guest);
      guestUntil = guest ? r.data.expires_at : null;
      document.body.classList.toggle("guest", guest);
      tick();
      go(view);
      takeFocus();
      pollCast();
    }, again);
  }

  // The LG TV only sends number keys to the page once it has the keyboard focus; until then
  // the first presses went to the TV itself and only the arrows "woke" the page. Take the
  // focus at start, when the app comes back to the front, and after the pointer is used.
  function takeFocus() {
    try {
      window.focus();
    } catch (e) {
      /* not allowed here: the arrows still work */
    }
    if (!document.activeElement || document.activeElement === document.body) {
      var b = document.querySelector('[data-view="' + view + '"]');
      if (b) b.focus();
    }
  }
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) takeFocus();
  });
  document.addEventListener("webOSRelaunch", takeFocus);
  window.addEventListener("load", takeFocus);

  // ---- Library (M10): cards to browse on the TV, and what a phone shows on it ----
  var libData = null;
  var libCard = null;
  var overlay = null;
  var overlayItem = null;
  var overlayFromPhone = false;
  var overlayFrame = null;
  var castSeq = -1;
  var castTv = ""; // which cast this TV is following: '' (every home TV) or its own id
  var overlayTrack = 0;
  var current = null; // what is on screen: the item, or the playlist step being shown
  function castPath() {
    return "library/cast?tv=" + encodeURIComponent(castTv);
  }

  function libraryView() {
    return api("GET", "library").then(function (r) {
      if (!r.ok || !r.data) throw new Error("offline");
      libData = r.data;
      var card = null;
      libData.cards.forEach(function (c) {
        if (c.id === libCard) card = c;
      });
      if (!card)
        return (
          '<div class="lib"><h2 class="lib-title">Library</h2><div class="lib-grid">' +
          libData.cards
            .map(function (c) {
              return (
                '<button class="lib-card" data-lib-card="' +
                esc(c.id) +
                '"><span class="lib-emoji">' +
                esc(c.emoji || "📁") +
                "</span><b>" +
                esc(c.name) +
                "</b><small>" +
                c.items.length +
                (c.items.length === 1 ? " item" : " items") +
                "</small></button>"
              );
            })
            .join("") +
          "</div></div>"
        );
      return (
        '<div class="lib"><h2 class="lib-title"><button class="lib-back" data-lib-back="1">‹ Library</button> ' +
        esc((card.emoji || "📁") + " " + card.name) +
        "</h2>" +
        (card.items.length
          ? '<div class="lib-grid">' +
            card.items
              .map(function (it, i) {
                return (
                  '<button class="lib-card lib-tile" data-lib-item="' +
                  i +
                  '">' +
                  (it.thumb
                    ? '<img src="' + esc(it.thumb) + '" alt="">'
                    : '<span class="lib-emoji">' + typeIcon(it.type) + "</span>") +
                  "<b>" +
                  esc(it.title) +
                  "</b></button>"
                );
              })
              .join("") +
            "</div>"
          : '<p class="empty">Nothing here yet.</p>') +
        "</div>"
      );
    });
  }
  function typeIcon(t) {
    return (
      { image: "🖼️", pdf: "📄", video: "🎬", html: "🧩", youtube: "▶️", playlist: "🎞️" }[t] || "📁"
    );
  }

  // An HTML page is laid out PAGE_WIDTH wide (a laptop screen), then scaled to fill the TV.
  var PAGE_WIDTH = 1024;
  function fitPage() {
    var body = $("cast-body");
    var f = body && body.querySelector("iframe.fit");
    if (!f) return;
    var w = body.clientWidth;
    var hgt = body.clientHeight;
    if (!w || !hgt) return;
    var scale = w / PAGE_WIDTH;
    f.style.width = PAGE_WIDTH + "px";
    f.style.height = Math.round(hgt / scale) + "px";
    f.style.transform = "scale(" + scale + ")";
  }
  window.addEventListener("resize", fitPage);

  function youtubeSrc(id) {
    return (
      "https://www.youtube-nocookie.com/embed/" +
      encodeURIComponent(id) +
      "?rel=0&modestbranding=1&playsinline=1&enablejsapi=1&autoplay=1&origin=" +
      encodeURIComponent(location.origin)
    );
  }

  /* Keep the TV awake while something is showing. A video playing inside YouTube's frame
     doesn't count as "busy" to every TV, so after a while its screen saver would come on.
     We ask for a screen wake lock where the browser has one, and also play a tiny silent
     video of our own (a 2×2 picture that changes every few seconds), which TVs do count. */
  var wake = { lock: null, video: null, timer: 0 };
  function keepAwake(on) {
    if (!on) {
      if (wake.lock) wake.lock.release().catch(function () {});
      wake.lock = null;
      clearInterval(wake.timer);
      if (wake.video) {
        wake.video.pause();
        if (wake.video.parentNode) wake.video.parentNode.removeChild(wake.video);
      }
      wake.video = null;
      return;
    }
    if (navigator.wakeLock && !wake.lock)
      navigator.wakeLock
        .request("screen")
        .then(function (l) {
          if (overlay) wake.lock = l;
          else l.release();
        })
        .catch(function () {});
    if (wake.video) return;
    var canvas = document.createElement("canvas");
    if (!canvas.captureStream) return;
    canvas.width = canvas.height = 2;
    var g = canvas.getContext("2d");
    var n = 0;
    var paint = function () {
      g.fillStyle = n++ % 2 ? "#000" : "#010101";
      g.fillRect(0, 0, 2, 2);
    };
    paint();
    var v = document.createElement("video");
    v.muted = true;
    v.setAttribute("muted", "");
    v.setAttribute("playsinline", "");
    v.setAttribute("aria-hidden", "true");
    v.className = "keep-awake";
    v.srcObject = canvas.captureStream(1);
    document.body.appendChild(v);
    var p = v.play();
    if (p && p.catch) p.catch(function () {});
    wake.video = v;
    wake.timer = setInterval(paint, 5000);
  }
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && overlay) {
      wake.lock = null;
      keepAwake(true);
    }
  });

  function closeOverlay(tellHub) {
    keepAwake(false);
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    if (tellHub && overlayFromPhone) api("DELETE", castPath());
    overlay = null;
    overlayItem = null;
    overlayFrame = null;
    overlayFromPhone = false;
  }

  function openOverlay(it, page, playing, fromPhone, track) {
    closeOverlay(false);
    overlayItem = it;
    overlayTrack = track || 0;
    overlayFromPhone = fromPhone;
    overlay = document.createElement("div");
    overlay.className = "cast";
    overlay.innerHTML =
      '<div class="cast-bar"><b>' +
      esc(it.title) +
      '</b><span class="cast-page" id="cast-page"></span>' +
      '<button data-cast-close="1">✕ Close</button></div><div class="cast-body" id="cast-body"></div>';
    document.body.appendChild(overlay);
    keepAwake(true);
    if (it.type === "playlist") showTrack(overlayTrack, page);
    else showItem(it, page, playing);
  }

  /** Puts one thing on screen: the item itself, or one step of a playlist. */
  function showItem(it, page, playing) {
    current = it;
    overlayFrame = null;
    $("cast-page").textContent = "";
    var body = $("cast-body");
    body.innerHTML = "";
    if (it.type === "image") body.innerHTML = '<img src="' + esc(it.url) + '" alt="">';
    else if (it.type === "pdf") showPage(page || 1);
    else if (it.type === "video") {
      body.innerHTML = '<video src="' + esc(it.url) + '" autoplay playsinline controls></video>';
      var v = body.querySelector("video");
      v.addEventListener("ended", trackEnded);
      if (playing === false) v.pause();
    } else if (it.type === "html") {
      body.innerHTML =
        // Locked down by the hub's own policy for the page (CSP sandbox).
        '<iframe class="fit" allow="autoplay" src="' +
        esc(it.url) +
        '#ob-tv" title="' +
        esc(it.title) +
        '"></iframe>';
      overlayFrame = body.querySelector("iframe");
      fitPage();
    } else if (it.type === "youtube") {
      showYoutube(it.youtube_id, it.title);
    }
  }

  function showYoutube(id, title) {
    var body = $("cast-body");
    body.innerHTML =
      '<iframe allow="autoplay; encrypted-media; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin" src="' +
      esc(youtubeSrc(id)) +
      '" title="' +
      esc(title) +
      '"></iframe>';
    overlayFrame = body.querySelector("iframe");
    var frame = overlayFrame;
    frame.addEventListener("load", function () {
      if (frame === overlayFrame)
        frame.contentWindow.postMessage(JSON.stringify({ event: "listening", id: 1 }), "*");
    });
  }

  /** A Library item the TV already has (opened from the TV's own Library). */
  function libItem(id) {
    var found = null;
    if (id && libData)
      libData.cards.forEach(function (c) {
        c.items.forEach(function (i) {
          if (i.id === id) found = i;
        });
      });
    return found;
  }

  /** One step of a playlist, with "2 of 5" in the bar. Pictures, PDFs and pages wait for Next. */
  function showTrack(n, page) {
    var list = (overlayItem && overlayItem.playlist) || [];
    if (!list.length) return;
    overlayTrack = Math.max(0, Math.min(n, list.length - 1));
    var v = list[overlayTrack];
    var label = function () {
      return overlayTrack + 1 + " of " + list.length + (v.title ? " · " + v.title : "");
    };
    var shown = v.show || libItem(v.item);
    if (shown) showItem(shown, page || 1, true);
    else if (v.id) showItem({ type: "youtube", youtube_id: v.id, title: v.title });
    else return trackEnded(); // removed from the Library since
    var pageNote = $("cast-page").textContent;
    $("cast-page").textContent =
      label() + (current.type === "pdf" && pageNote ? " · " + pageNote : "");
  }

  /** Right and left on the TV remote: next or previous video (and tell the phone's remote). */
  function skipTrack(by) {
    var list = overlayItem.playlist || [];
    var n = Math.max(0, Math.min(overlayTrack + by, list.length - 1));
    if (n === overlayTrack) return;
    showTrack(n);
    if (overlayFromPhone)
      api("PATCH", castPath(), { track: n }).then(function (r) {
        if (r.ok && r.data) castSeq = r.data.seq;
      });
  }

  /** A video ended: the next one in the playlist, or back to the calendar after the last. */
  function trackEnded() {
    var list = (overlayItem && overlayItem.playlist) || [];
    if (!overlayItem || overlayItem.type !== "playlist") return closeOverlay(true);
    if (overlayTrack + 1 < list.length) {
      var next = overlayTrack + 1;
      showTrack(next);
      if (overlayFromPhone)
        api("PATCH", castPath(), { track: next }).then(function (r) {
          if (r.ok && r.data) castSeq = r.data.seq; // already playing it: no reload
        });
    } else closeOverlay(true);
  }

  function showPage(n) {
    var it = current;
    if (!it || it.type !== "pdf") return;
    var urls = it.page_urls || [];
    n = Math.max(1, Math.min(n, urls.length || 1));
    $("cast-body").innerHTML = urls.length
      ? '<img src="' + esc(urls[n - 1]) + '" alt="Page ' + n + '">'
      : '<p class="empty">This PDF has no pages to show.</p>';
    $("cast-page").textContent = urls.length > 1 ? "Page " + n + " of " + urls.length : "";
    overlay.setAttribute("data-page", String(n));
  }

  function youtubeCommand(func, args) {
    if (overlayFrame)
      overlayFrame.contentWindow.postMessage(
        JSON.stringify({ event: "command", func: func, args: args || [] }),
        "*",
      );
  }

  /** What the phone's remote asked for: a page, play or pause, start again, scroll, Space. */
  function applyCast(c) {
    if (overlayItem.type === "playlist" && c.track !== overlayTrack)
      return showTrack(c.track, c.page);
    var it = current;
    if (it.type === "pdf") {
      if (overlayItem.type === "playlist") showTrack(overlayTrack, c.page);
      else showPage(c.page);
    }
    var v = overlay.querySelector("video");
    if (v) {
      if (c.command === "restart") v.currentTime = 0;
      if (c.playing && v.paused) v.play();
      else if (!c.playing && !v.paused) v.pause();
    }
    if (it.type === "youtube") {
      if (c.command === "restart") youtubeCommand("seekTo", [0, true]);
      youtubeCommand(c.playing ? "playVideo" : "pauseVideo");
    }
    if (it.type === "html" && c.command && overlayFrame)
      overlayFrame.contentWindow.postMessage({ openbaya_cmd: c.command }, "*");
  }

  function pollCast() {
    if (!token()) return;
    api("GET", "library/cast").then(function (r) {
      if (!r.ok || !r.data) return;
      var c = r.data;
      castTv = c.tv || "";
      if (guest && c.guest_until && c.guest_until !== guestUntil) {
        guestUntil = c.guest_until; // moved on a phone
        if (!overlay) go(view);
      }
      if (!c.showing) {
        if (overlay && overlayFromPhone) closeOverlay(false);
        castSeq = -1;
        return;
      }
      if (c.seq === castSeq) return;
      var same = overlay && overlayFromPhone && overlayItem && overlayItem.id === c.showing.id;
      castSeq = c.seq;
      if (!same) openOverlay(c.showing, c.page, c.playing, true, c.track);
      else applyCast(c);
    });
  }

  /* HTML pages that read aloud: the page runs sandboxed, with nothing on the TV pressed to let
     it make sound, so its speech is sent up here and the TV page speaks it. */
  function speakForPage(d) {
    var syn = window.speechSynthesis;
    var reply = function (what) {
      if (overlayFrame)
        overlayFrame.contentWindow.postMessage({ openbaya_speech: what, id: d.id }, "*");
    };
    if (d.openbaya === "speak-cancel") {
      if (syn) syn.cancel();
      return;
    }
    if (!syn || !window.SpeechSynthesisUtterance) {
      noVoice();
      return reply("error");
    }
    var u = new SpeechSynthesisUtterance(String(d.text || "").slice(0, 2000));
    if (d.lang) u.lang = d.lang;
    u.rate = Number(d.rate) || 1;
    u.pitch = Number(d.pitch) || 1;
    u.volume = d.volume == null ? 1 : Number(d.volume);
    u.onstart = function () {
      reply("start");
    };
    u.onend = function () {
      reply("end");
    };
    u.onerror = function () {
      reply("error");
    };
    syn.speak(u);
    setTimeout(function () {
      if (syn.getVoices && !syn.getVoices().length && !syn.speaking) noVoice();
    }, 1500);
  }
  function noVoice() {
    var p = $("cast-page");
    if (p && current && current.type === "html") p.textContent = "This TV can't read aloud";
  }

  window.addEventListener("message", function (ev) {
    if (!overlayFrame || ev.source !== overlayFrame.contentWindow) return;
    var d = ev.data;
    if (current && current.type === "html") {
      if (d && (d.openbaya === "speak" || d.openbaya === "speak-cancel")) return speakForPage(d);
      if (d && d.openbaya === "state" && typeof d.state === "string")
        api("PUT", "library/items/" + current.id + "/state", { state: d.state });
      return;
    }
    try {
      if (typeof d === "string") d = JSON.parse(d);
    } catch (e) {
      return;
    }
    if (d && d.event === "infoDelivery" && d.info && d.info.playerState === 0) trackEnded();
  });

  document.addEventListener("click", function (ev) {
    var t = ev.target && ev.target.closest ? ev.target : null;
    if (!t) return;
    if (t.closest("[data-cast-close]")) return closeOverlay(true);
    var cardBtn = t.closest("[data-lib-card]");
    var itemBtn = t.closest("[data-lib-item]");
    if (t.closest("[data-lib-back]")) {
      libCard = null;
      load();
    } else if (itemBtn && libData) {
      libData.cards.forEach(function (c) {
        if (c.id === libCard)
          openOverlay(c.items[Number(itemBtn.getAttribute("data-lib-item"))], 1, true, false);
      });
    } else if (cardBtn) {
      libCard = cardBtn.getAttribute("data-lib-card");
      load();
    }
  });

  /** Keys while something from the Library is on screen: Back closes, arrows or Page keys turn PDF pages. */
  function overlayKey(ev) {
    if (!overlay) return false;
    var page = Number(overlay.getAttribute("data-page") || "1");
    if (ev.keyCode === KEY.back || ev.keyCode === KEY.esc || ev.keyCode === KEY.bksp)
      closeOverlay(true);
    else if (
      overlayItem &&
      overlayItem.type === "playlist" &&
      (ev.keyCode === KEY.right || ev.keyCode === 34)
    )
      skipTrack(1);
    else if (
      overlayItem &&
      overlayItem.type === "playlist" &&
      (ev.keyCode === KEY.left || ev.keyCode === 33)
    )
      skipTrack(-1);
    else if (ev.keyCode === KEY.right || ev.keyCode === 34) showPage(page + 1);
    else if (ev.keyCode === KEY.left || ev.keyCode === 33) showPage(page - 1);
    else return true; // other keys do nothing while it's showing
    ev.preventDefault();
    return true;
  }

  // ---- Remote ----
  var showKeys = /[?&]keys\b/.test(location.search);
  document.addEventListener("keydown", function (ev) {
    if (showKeys) {
      var k = $("keys");
      k.hidden = false;
      k.textContent = "key " + ev.keyCode + (ev.key ? " (" + ev.key + ")" : "");
    }
    if (!token()) return;
    if (overlayKey(ev)) return;
    if (guest) return;
    var i = VIEWS.map(function (v) {
      return v.id;
    }).indexOf(view);
    // Number buttons: the LG browser keeps the arrows, OK and Back for itself, but passes
    // numbers through, so 1 to 5 pick a view (#82). Top row and number pad both work.
    var n =
      ev.keyCode >= 49 && ev.keyCode <= 57
        ? ev.keyCode - 48
        : ev.keyCode >= 97 && ev.keyCode <= 105
          ? ev.keyCode - 96
          : 0;
    if (ev.keyCode === 48 || ev.keyCode === 96) location.reload();
    else if (n && n <= VIEWS.length) go(VIEWS[n - 1].id);
    else if (ev.keyCode === KEY.right) go(VIEWS[(i + 1) % VIEWS.length].id);
    else if (ev.keyCode === KEY.left) go(VIEWS[(i + VIEWS.length - 1) % VIEWS.length].id);
    else if (
      ev.keyCode === KEY.ok &&
      document.activeElement &&
      document.activeElement.dataset.refresh
    )
      location.reload();
    else if (ev.keyCode === KEY.ok && document.activeElement && document.activeElement.dataset.view)
      go(document.activeElement.dataset.view);
    else if (ev.keyCode === KEY.back || ev.keyCode === KEY.esc || ev.keyCode === KEY.bksp) {
      // Back goes home to Today; on Today the TV's own Back handling takes over.
      if (view !== "today") {
        ev.preventDefault();
        go("today");
      }
    } else return;
    if (ev.keyCode !== KEY.back) ev.preventDefault();
  });
  $("views").addEventListener("click", function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest("button") : ev.target;
    if (b && b.dataset && b.dataset.refresh) return location.reload();
    var v = b && b.dataset && b.dataset.view;
    if (v) go(v);
  });

  // Auto-refresh: data every 5 minutes, clock every 20 seconds, and after the TV wakes.
  setInterval(tick, 20000);
  // A phone can put something from the Library on the TV: look every 4 seconds.
  setInterval(pollCast, 4000);
  setInterval(function () {
    if (!token()) return;
    // Left on all night, "tomorrow" becomes today (unless the week or the Library is open).
    var due = viewForNow();
    if (due !== viewed) {
      viewed = due;
      if (view === "today" || view === "tomorrow") {
        view = due;
        drawViews();
      }
    }
    // The Library is left alone: a redraw would lose the place on it.
    if (view !== "library" || guest) load();
    // Pick up settings changed on a phone: theme, 12/24-hour clock.
    api("GET", "household").then(function (r) {
      if (!r.ok || !r.data) return;
      twelve = r.data.clock !== "24h";
      keepPeople(r.data.people);
      if (r.data.tv_theme) document.documentElement.setAttribute("data-theme", r.data.tv_theme);
    });
  }, REFRESH_MS);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && token() && Date.now() - lastLoaded > 60000) load();
  });

  tick();
  if (token()) start();
  else showPairing();
})();

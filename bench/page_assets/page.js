// The documentation's Gallery and Comparison pages (bench/gallery.py, bench/compare/page.py): the tabs of a table,
// the marks of issues, the animations, the image viewer. Without JavaScript the page shows everything but the viewer,
// and the animations play without a way to pause them; nothing is loaded from other servers.
(() => {
  const root = document.documentElement;
  root.classList.add("la-js");
  const store = {
    get(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* private mode: not remembered */ } },
  };

  // --- a link to a card inside a folded block opens it
  function reveal() {
    let el = null;
    try { el = document.getElementById(decodeURIComponent(window.location.hash.slice(1))); } catch (e) { /* not an id */ }
    if (!el || !el.closest(".la-bench")) return;
    for (let d = el.closest("details"); d; d = d.parentElement.closest("details")) d.open = true;
    el.scrollIntoView();
  }
  window.addEventListener("hashchange", reveal);
  if (window.location.hash) reveal();

  // --- one tab at a time: a measure of a table, or the language of the code. Tab bars with data-remember make the same
  // choice everywhere on the page, and at the next visit
  const choices = [];
  document.querySelectorAll(".la-bench .tabs").forEach((bar) => {
    const tabs = Array.from(bar.querySelectorAll(".tab"));
    const panes = tabs.map((t) => document.getElementById(t.getAttribute("aria-controls")));
    function select(i) {
      tabs.forEach((t, k) => {
        t.setAttribute("aria-selected", k === i ? "true" : "false");
        t.tabIndex = k === i ? 0 : -1;
        if (panes[k]) panes[k].hidden = k !== i;
      });
    }
    const key = bar.dataset.remember;
    const choose = (i) => {
      select(i);
      if (!key) return;
      const top = bar.getBoundingClientRect().top;
      store.set(key, tabs[i].dataset.choice);
      choices.forEach((c) => c(key, tabs[i].dataset.choice));
      window.scrollBy(0, bar.getBoundingClientRect().top - top); // open code above changes its height
    };
    const take = (k, choice) => {
      const i = k === key ? tabs.findIndex((t) => t.dataset.choice === choice) : -1;
      if (i >= 0) select(i);
    };
    if (key) choices.push(take);
    tabs.forEach((t, i) => {
      t.addEventListener("click", () => choose(i));
      t.addEventListener("keydown", (e) => {
        const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        const k = (i + d + tabs.length) % tabs.length;
        choose(k);
        tabs[k].focus();
      });
    });
    select(0);
    if (key) take(key, store.get(key));
  });

  // --- a comparison's images whole or their densest part
  document.querySelectorAll(".la-bench button.whole").forEach((b) => b.addEventListener("click", () => {
    const box = b.closest(".case");
    const on = !box.classList.contains("whole");
    box.classList.toggle("whole", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
    b.textContent = on ? "show densest regions" : "show full images";
  }));

  // --- the marks of issues in the comparison's drawings, each switched on or off, or all at once: a drawing's address
  // ends in #hide-<letters> (the letters of the hidden issues in alphabetical order), which its own style sheet reads
  // as :target. Every set of switches on the page (above the problems, in the viewer) shows the same choice.
  const issueBoxes = Array.from(document.querySelectorAll(".la-bench input.issue"));
  const kinds = Array.from(new Set(issueBoxes.map((b) => b.value))).sort();
  let hidden = new Set((store.get("la-bench-hide") || "").split("").filter((k) => kinds.includes(k)));
  const fragment = () => {
    const h = kinds.filter((k) => hidden.has(k)).join("");
    return h ? "#hide-" + h : "";
  };
  const addressed = (u) => u.split("#")[0] + fragment();
  function issues(remember) {
    issueBoxes.forEach((b) => { b.checked = !hidden.has(b.value); });
    document.querySelectorAll(".la-bench button.issues-all").forEach((b) => {
      b.textContent = hidden.size === kinds.length ? "show all" : "hide all";
    });
    const readdress = (el, attr) => {
      const u = el && el.getAttribute(attr);
      if (u && addressed(u) !== u) el.setAttribute(attr, addressed(u));
    };
    document.querySelectorAll(".la-bench a.shot[data-issues]").forEach((a) => {
      readdress(a, "href");
      readdress(a.querySelector("img"), "src");
    });
    if (remember) store.set("la-bench-hide", Array.from(hidden).sort().join(""));
    document.dispatchEvent(new CustomEvent("la-issues"));
  }
  if (kinds.length) {
    issueBoxes.forEach((b) => b.addEventListener("change", () => {
      if (b.checked) hidden.delete(b.value); else hidden.add(b.value);
      issues(true);
    }));
    document.querySelectorAll(".la-bench button.issues-all").forEach((b) => b.addEventListener("click", () => {
      hidden = hidden.size === kinds.length ? new Set() : new Set(kinds);
      issues(true);
    }));
    issues(false);
  }

  // --- every problem's other drawings unfolded, or folded again
  document.querySelectorAll(".la-bench button.others-all").forEach((b) => b.addEventListener("click", () => {
    const on = b.getAttribute("aria-pressed") !== "true";
    document.querySelectorAll(".la-bench details.others").forEach((d) => { d.open = on; });
    b.setAttribute("aria-pressed", on ? "true" : "false");
    b.textContent = on ? "fold all drawings" : "unfold all drawings";
  }));

  // --- the animations. Each plays by itself, as an image; put into the page, the same SVG can be paused. It rests while
  // it is out of view or the viewer is open. For those who prefer no motion it waits at its still frame to be played.
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const films = [];
  // where the page shows the pictures made for a phone (bench/page.py: PHONE)
  const phone = window.matchMedia("(max-width: 37.5em)");
  const viewing = () => root.classList.contains("la-viewing");
  document.querySelectorAll(".la-bench .motion").forEach((box) => {
    const a = box.querySelector("a.shot"), button = box.querySelector(".play");
    let svg = null, on = !still.matches, inView = false, asked = false;
    function update() {
      if (!svg) return;
      if (on && inView && !viewing()) svg.unpauseAnimations(); else svg.pauseAnimations();
      button.classList.toggle("paused", !on);
      button.setAttribute("aria-label", on ? "Pause the animation" : "Play the animation");
    }
    async function load() {
      asked = true;
      const r = await fetch((phone.matches && a.dataset.phone) || a.href);
      if (!r.ok) return;
      const el = new DOMParser().parseFromString(await r.text(), "image/svg+xml").documentElement;
      if (el.localName !== "svg" || typeof el.pauseAnimations !== "function") return;
      const title = el.querySelector("title");
      if (title) title.remove(); // else a tooltip over the whole drawing
      svg = document.importNode(el, true);
      svg.classList.add("film");
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", a.querySelector("img").alt);
      a.querySelector("picture").hidden = true;
      a.appendChild(svg);
      if (!on) svg.setCurrentTime(Number(box.dataset.stillAt) || 0);
      button.hidden = false;
      update();
    }
    button.addEventListener("click", () => { on = !on; update(); });
    new IntersectionObserver((seen) => {
      inView = seen[seen.length - 1].isIntersecting;
      if (inView && !asked) load().catch(() => { /* it stays an image */ });
      update();
    }, { rootMargin: "100px" }).observe(box);
    films.push(update);
  });

  // --- the image viewer. Pinch, double-tap, the wheel or the buttons zoom; a drag pans; a swipe at fit, the arrow
  // buttons or keys step through the images of one group (one problem drawn by every method, or the cards of the
  // gallery) and keep the view between images of the same canvas, for comparing the same spot. A zoom scales the image with a transform while it runs; once it settles, the scale becomes the image's layout size, so that the
  // browser draws a vector image again at that size instead of magnifying a bitmap (up to MAXPX pixels).
  const dlg = document.getElementById("viewer");
  if (!dlg || typeof dlg.showModal !== "function") return;
  const $ = (id) => document.getElementById(id);
  const stage = $("v-stage"), img = $("v-img"), cap = $("v-cap"), pct = $("v-pct");
  const prev = $("v-prev"), next = $("v-next");
  const ptrs = new Map();
  const MAXPX = 40e6;
  let shots = [], cur = -1, natW = 1, natH = 1, baseW = 1, vector = false, fw = 1, fh = 1, s = 1, cs = 1, X = 0, Y = 0;
  let nudge = 0, g = null, tap = null, timer = 0;

  const rect = () => stage.getBoundingClientRect();
  const at = (e) => { const r = rect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  // vector images: up to their zoom size (data-w); raster images: up to 4 screen px per image px
  const maxScale = () => Math.max(4, ((vector ? 1 : 4) * natW) / fw);
  const visible = (a) => a.getClientRects().length > 0;

  function fit() {
    const r = rect();
    const k = Math.min(r.width / natW, r.height / natH);
    fw = natW * k;
    fh = natH * k;
  }
  function commit() {
    timer = 0;
    const target = Math.min(s, Math.max(1, Math.sqrt(MAXPX / (fw * fh))));
    if (!vector || Math.abs(target - cs) < 1e-3) return;
    cs = target;
    apply2(false);
  }
  function apply2(animate) {
    const r = rect();
    s = Math.min(Math.max(s, 1), maxScale());
    const w = fw * s, h = fh * s;
    X = w <= r.width ? (r.width - w) / 2 : Math.min(0, Math.max(r.width - w, X));
    Y = h <= r.height ? (r.height - h) / 2 : Math.min(0, Math.max(r.height - h, Y));
    img.style.transition = animate && !still.matches ? "transform 0.2s ease-out" : "none";
    img.style.width = fw * cs + "px";
    img.style.height = fh * cs + "px";
    img.style.transform = "translate(" + (X + nudge) + "px, " + Y + "px) scale(" + s / cs + ")";
    pct.textContent = Math.round((100 * w) / baseW) + "%";
    stage.classList.toggle("zoomed", s > 1.001);
    if (vector && Math.abs(s - cs) > 1e-3) {
      clearTimeout(timer);
      timer = setTimeout(commit, animate ? 260 : 180);
    }
  }
  function zoomAt(px, py, ns, animate) {
    ns = Math.min(Math.max(ns, 1), maxScale());
    X = px - ((px - X) / s) * ns;
    Y = py - ((py - Y) / s) * ns;
    s = ns;
    apply2(animate);
  }
  function zoomBy(k) {
    const r = rect();
    zoomAt(r.width / 2, r.height / 2, s * k, true);
  }
  function show(i, keepView) {
    const a = shots[i];
    if (!a) return;
    // on a phone, the picture made for it, where there is one: a vector image, too
    const own = phone.matches && a.dataset.phone ? a.dataset.phoneSize.split(" ").map(Number) : null;
    const w = own ? 6 * own[0] : Number(a.dataset.w) || 1, h = own ? 6 * own[1] : Number(a.dataset.h) || 1;
    const bw = own ? own[0] : Number(a.dataset.bw) || w;
    // the same canvas (width and aspect): keep the zoom and the spot, whatever the image's resolution
    const keep = keepView && bw === baseW && Math.abs(h / w - natH / natW) < 1e-3;
    const thumb = a.querySelector("img");
    cur = i;
    natW = w;
    natH = h;
    baseW = bw;
    vector = a.dataset.vector === "1";
    cs = 1;
    img.src = a.dataset.issues ? thumb.src : thumb.currentSrc || thumb.src;
    img.alt = thumb.alt;
    cap.textContent = (a.dataset.caption || thumb.alt) + (shots.length > 1 ? " · " + (i + 1) + " of " + shots.length : "");
    const film = a.closest(".motion");
    const full = film && still.matches ? (own && a.dataset.phoneStill) || film.dataset.still : own ? a.dataset.phone : a.href;
    if (new URL(full, document.baseURI).href !== img.src) {
      const hi = new Image();
      hi.onload = () => { if (cur === i) img.src = full; };
      hi.src = full;
    }
    prev.disabled = i === 0;
    next.disabled = i === shots.length - 1;
    const sx = s;
    fit();
    s = keep ? sx : 1;
    nudge = 0;
    // a card that shows a detail: open on that detail
    const crop = !keep && a.dataset.crop && !a.closest(".whole") ? a.dataset.crop.split(",").map(Number) : null;
    if (crop) {
      const r = rect();
      const [cx, cy, cw, ch] = crop;
      s = Math.min(maxScale(), Math.max(1, Math.min(r.width / (cw * fw), r.height / (ch * fh))));
      X = r.width / 2 - (cx + cw / 2) * fw * s;
      Y = r.height / 2 - (cy + ch / 2) * fh * s;
    }
    apply2(false);
  }
  function step(d) {
    if (cur + d >= 0 && cur + d < shots.length) show(cur + d, true);
  }

  document.addEventListener("click", (e) => {
    const a = e.target.closest("a.shot");
    if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (!a.closest(".la-bench")) return;
    // a group with data-all: every drawing of it, folded or not
    const group = a.closest("[data-group]");
    shots = Array.from(group ? group.querySelectorAll("a.shot") : document.querySelectorAll(".la-bench a.shot.hero"))
      .filter((x) => (group && group.dataset.all) || visible(x));
    root.classList.add("la-viewing");
    films.forEach((update) => update());
    if (!dlg.open) dlg.showModal();
    show(Math.max(0, shots.indexOf(a)), false);
  });
  // the marks of issues switched while the viewer is open: the same drawing at its new address, at the same view
  document.addEventListener("la-issues", () => {
    const a = shots[cur];
    if (dlg.open && a && a.dataset.issues) img.src = a.href;
  });
  dlg.addEventListener("close", () => {
    root.classList.remove("la-viewing");
    films.forEach((update) => update());
    img.removeAttribute("src"); // an animation would play on
    cur = -1;
    ptrs.clear();
    g = null;
  });
  $("v-close").addEventListener("click", () => dlg.close());
  $("v-in").addEventListener("click", () => zoomBy(1.6));
  $("v-out").addEventListener("click", () => zoomBy(1 / 1.6));
  $("v-fit").addEventListener("click", () => { s = 1; apply2(true); });
  prev.addEventListener("click", () => step(-1));
  next.addEventListener("click", () => step(1));
  dlg.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") step(-1);
    else if (e.key === "ArrowRight") step(1);
    else if (e.key === "+" || e.key === "=") zoomBy(1.6);
    else if (e.key === "-" || e.key === "_") zoomBy(1 / 1.6);
    else if (e.key === "0") { s = 1; apply2(true); }
    else return;
    e.preventDefault();
  });
  window.addEventListener("resize", () => { if (dlg.open) { fit(); apply2(false); } });

  // one pointer pans (at fit: swipes), two pinch around their midpoint; a second tap toggles the zoom
  function begin(before) {
    const p = Array.from(ptrs.values());
    if (p.length >= 2) {
      const a = p[0], b = p[1];
      g = { pinch: true, d: Math.hypot(b.x - a.x, b.y - a.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, s, X, Y };
    } else if (p.length === 1) {
      g = { pinch: false, x: p[0].x, y: p[0].y, s, X, Y, t: performance.now(), moved: false, multi: !!before };
    } else g = null;
  }
  stage.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    stage.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, at(e));
    begin(ptrs.size > 1 ? g : null);
    stage.classList.add("dragging");
  });
  stage.addEventListener("pointermove", (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, at(e));
    if (!g) return;
    const p = Array.from(ptrs.values());
    if (g.pinch) {
      if (p.length < 2) return;
      const a = p[0], b = p[1];
      const ns = Math.min(Math.max((g.s * Math.hypot(b.x - a.x, b.y - a.y)) / g.d, 1), maxScale());
      X = (a.x + b.x) / 2 - ((g.mx - g.X) / g.s) * ns;
      Y = (a.y + b.y) / 2 - ((g.my - g.Y) / g.s) * ns;
      s = ns;
      apply2(false);
      return;
    }
    const dx = p[0].x - g.x, dy = p[0].y - g.y;
    if (!g.moved && Math.abs(dx) + Math.abs(dy) > 8) g.moved = true;
    if (!g.moved) return;
    if (g.s > 1.001) {
      X = g.X + dx;
      Y = g.Y + dy;
    } else if (!g.multi) nudge = dx * 0.6;
    apply2(false);
  });
  function end(e) {
    if (!ptrs.has(e.pointerId)) return;
    const q = e.type === "pointercancel" ? ptrs.get(e.pointerId) : at(e);
    ptrs.delete(e.pointerId);
    const was = g;
    if (ptrs.size > 0) { begin(was); return; }
    g = null;
    stage.classList.remove("dragging");
    const swiping = nudge !== 0;
    nudge = 0;
    if (!was || was.pinch || was.multi || e.type === "pointercancel") { apply2(true); return; }
    if (!was.moved) {
      const now = performance.now();
      if (now - was.t > 350) { tap = null; return; }
      if (tap && now - tap.t < 400 && Math.hypot(q.x - tap.x, q.y - tap.y) < 32) {
        tap = null;
        if (s > 1.001) { s = 1; apply2(true); }
        else zoomAt(q.x, q.y, Math.max(2.5, natW / 2 / fw), true);
      } else tap = { t: now, x: q.x, y: q.y };
      return;
    }
    tap = null;
    const dx = q.x - was.x, dy = q.y - was.y;
    const d = dx < 0 ? 1 : -1;
    if (was.s <= 1.001 && Math.abs(dx) > 60 && Math.abs(dx) > 1.5 * Math.abs(dy) && cur + d >= 0 && cur + d < shots.length) {
      step(d);
    } else if (swiping) apply2(true);
  }
  stage.addEventListener("pointerup", end);
  stage.addEventListener("pointercancel", end);
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    const p = at(e);
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    zoomAt(p.x, p.y, s * Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0015)), false);
  }, { passive: false });
})();

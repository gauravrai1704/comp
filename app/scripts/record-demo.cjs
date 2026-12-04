// Records the GapGuard demo video (no audio) with a visible cursor and subtitles.
//   1. npm run build && npx vite preview --port 4173
//   2. node scripts/record-demo.cjs            -> ../demo/raw.webm + ../demo/timeline.json
// Pass 1 loads everything once and caches Phoenix API responses; pass 2 replays them, so the
// recording has no loading pauses. Time is frozen at the same instant in both passes so the
// app requests identical URLs.
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const APP = process.env.APP_URL || "http://localhost:4173/";
const OUT = path.resolve(__dirname, "../../demo");
const CACHE = path.join(OUT, ".api-cache.json");
const W = 1280, H = 720;
const FIXED_TIME = Number(process.env.FIXED_TIME || Date.now());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Each scene: subtitle on screen, voiceover line for the script, and the actions to perform.
// A scene lasts at least as long as its voiceover takes to read (~2.6 words per second).
const SCENES = [
  { id: "title", sub: null, voice: "This is GapGuard: liquidation risk for Phoenix perps on Solana." },
  { id: "problem", sub: "Phoenix trades stocks, gold and oil 24/7. The real markets close.", voice: "Phoenix lets you trade stocks, gold and oil on Solana around the clock. But the real markets behind them close at night and on weekends. While they're closed, Phoenix caps price moves. When they reopen, the price jumps all at once, and if that jump crosses your liquidation price, you're gone before you can react." },
  { id: "board", sub: "Every Phoenix market, live: volatility, leverage, 24h liquidation risk, market hours", voice: "The market board shows every Phoenix market live: volatility, max leverage, the chance a max-leverage position is liquidated within a day, the closed-market cap, and a countdown to the next open or close." },
  { id: "gap", sub: "SHAZ reopened +12.9%, past its ±10% cap", voice: "Click any stock to see every reopen jump of the last six months against Phoenix's cap. This one, SHAZ, jumped almost thirteen percent against a ten percent cap. The cap does not protect you." },
  { id: "wallet", sub: "Paste any wallet. No sign-in. Read-only.", voice: "Now paste any wallet. No sign-in, read-only. Here's a real Phoenix trader with over a hundred positions." },
  { id: "verdict", sub: "One sentence: the biggest risk and what to do about it", voice: "At the top, one plain sentence: the riskiest position, its chance of liquidation in the next twenty-four hours, when its market closes, and how much to cut it to get under five percent." },
  { id: "scenario", sub: "What if the market reopens with a jump?", voice: "Drag the slider to test a reopen jump. Down eight percent: GapGuard shows exactly which positions get liquidated and how much money that is. Up eight percent hits the shorts instead." },
  { id: "card", sub: "Liquidation price from Phoenix's margin engine · fat-tailed Monte Carlo risk", voice: "Each position shows its liquidation price from Phoenix's own margin engine, and a twenty-four hour liquidation chance from a Monte Carlo simulation of the market's real price history, next to what a simple bell curve would say." },
  { id: "protect", sub: "One click: a Phoenix stop-loss, signed by your own wallet", voice: "One click to protect it. GapGuard suggests a stop, shows how likely it is to trigger, and has Phoenix build the order. Your own wallet signs it. GapGuard never touches your keys, and it tells you honestly that a stop can't save you from a reopen jump." },
  { id: "alerts", sub: "Alerts before a risky market closes · shareable link", voice: "Turn on alerts to be warned an hour before a risky market closes, and share a link to any wallet's report." },
  { id: "proof", sub: "Backtested on 197,714 historical positions", voice: "Does it work? We replayed four months of Phoenix prices: almost two hundred thousand positions. When GapGuard says safe, under one percent get liquidated, and it flagged eighty-five percent of real liquidations a day ahead." },
  { id: "calib", sub: "Predicted vs. what actually happened", voice: "Its predictions track what really happened, and beat the bell-curve model traders usually rely on." },
  { id: "reopens", sub: "215 reopens jumped more than 2% at once", voice: "And across thirteen hundred market reopens, two hundred and fifteen jumped more than two percent in one step. That's the risk nobody else shows." },
  { id: "end", sub: null, voice: "GapGuard. Built on Solana, because Phoenix makes every trader's state public in real time, so anyone can check any wallet's risk without giving up custody. It's open source and live today." },
];

async function run(record) {
  const cache = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, "utf8")) : {};
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  const browser = await chromium.launch({ proxy: proxy ? { server: proxy, bypass: "localhost,127.0.0.1" } : undefined });
  const ctx = await browser.newContext({
    viewport: { width: W, height: H },
    ignoreHTTPSErrors: true,
    ...(record ? { recordVideo: { dir: OUT, size: { width: W, height: H } } } : {}),
  });
  await ctx.grantPermissions(["notifications", "clipboard-read", "clipboard-write"], { origin: new URL(APP).origin });
  await ctx.route(/perp-api\.phoenix\.trade|api\.mainnet-beta\.solana\.com/, async (route) => {
    const req = route.request();
    const key = req.method() + " " + req.url() + " " + (req.postData() || "");
    if (cache[key]) return route.fulfill({ status: cache[key].status, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: cache[key].body });
    if (record) console.warn("cache miss", key.slice(0, 140));
    const res = await route.fetch();
    const body = await res.text();
    if (res.status() === 200) cache[key] = { status: 200, body };
    return route.fulfill({ response: res, body });
  });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(FIXED_TIME);
  const t0 = Date.now();
  const timeline = [];

  // Fake cursor + subtitle bar, re-installed after every navigation.
  await page.addInitScript(() => {
    const install = () => {
      if (document.getElementById("__cur")) return;
      const c = document.createElement("div");
      c.id = "__cur";
      c.style.cssText = "position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;pointer-events:none;transform:translate(-3px,-2px);transition:transform .05s";
      c.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2l14 9-6 1.5L8 19z" fill="#fff" stroke="#000" stroke-width="1.5" stroke-linejoin="round"/></svg>';
      document.body.appendChild(c);
      addEventListener("mousemove", (e) => { c.style.left = e.clientX + "px"; c.style.top = e.clientY + "px"; }, true);
      addEventListener("mousedown", (e) => {
        const r = document.createElement("div");
        r.style.cssText = `position:fixed;left:${e.clientX - 18}px;top:${e.clientY - 18}px;width:36px;height:36px;border-radius:50%;border:3px solid #22d3ee;z-index:2147483646;pointer-events:none;transition:all .45s ease-out;opacity:1`;
        document.body.appendChild(r);
        requestAnimationFrame(() => { r.style.transform = "scale(1.8)"; r.style.opacity = "0"; });
        setTimeout(() => r.remove(), 500);
      }, true);
      const s = document.createElement("div");
      s.id = "__sub";
      s.style.cssText = "position:fixed;left:50%;bottom:26px;transform:translateX(-50%);max-width:1000px;background:rgba(4,8,20,.88);color:#fff;font:600 21px/1.35 Inter,system-ui,sans-serif;padding:10px 20px;border-radius:12px;z-index:2147483645;pointer-events:none;text-align:center;border:1px solid rgba(34,211,238,.35);transition:opacity .25s;opacity:0";
      document.body.appendChild(s);
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", install);
    else install();
  });

  let mx = W / 2, my = H / 2;
  const move = async (x, y, steps = 28) => { await page.mouse.move(x, y, { steps }); mx = x; my = y; };
  const moveTo = async (loc, dx = 0.5, dy = 0.5) => {
    await loc.scrollIntoViewIfNeeded();
    const b = await loc.boundingBox();
    await move(b.x + b.width * dx, b.y + b.height * dy);
    return b;
  };
  const click = async (loc) => { await moveTo(loc); await sleep(250); await page.mouse.down(); await page.mouse.up(); };
  const sub = async (text) => {
    await page.evaluate((t) => {
      const s = document.getElementById("__sub");
      if (!s) return;
      if (t) { s.textContent = t; s.style.opacity = "1"; } else s.style.opacity = "0";
    }, text);
  };
  const scroll = async (dy, steps = 20) => { for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, dy / steps); await sleep(30); } };
  const card = async (html) => {
    await page.setContent(`<html><body style="margin:0;background:#0b1020;color:#e6ebf5;font-family:Inter,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh"><div style="text-align:center">${html}</div></body></html>`);
  };

  const actions = {
    title: async () => {
      // Title card laid over the app while it loads, so the recording has no loading screen.
      await page.goto(APP);
      await page.evaluate(() => {
        const o = document.createElement("div");
        o.id = "__title";
        o.style.cssText = "position:fixed;inset:0;z-index:2147483640;background:#0b1020;color:#e6ebf5;font-family:Inter,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;text-align:center;transition:opacity .6s";
        o.innerHTML = `<div><div style="font-size:64px;font-weight:800;letter-spacing:-.02em"><span style="color:#22d3ee">Gap</span>Guard</div>
          <div style="font-size:26px;color:#8a96b2;margin-top:12px">See your liquidation coming,<br>including the one that happens while the market is closed.</div>
          <div style="font-size:18px;color:#8a96b2;margin-top:28px">Liquidation risk for Phoenix perps on Solana</div></div>`;
        document.body.appendChild(o);
      });
      await page.waitForSelector("tr.clickable", { timeout: 300000 });
    },
    problem: async () => {
      await page.evaluate(() => { const o = document.getElementById("__title"); o.style.opacity = "0"; setTimeout(() => o.remove(), 700); });
      await page.mouse.move(mx, my);
      await sub(SCENES[1].sub);
      await moveTo(page.locator(".hero p"), 0.3, 0.5);
      await sleep(1500);
      await moveTo(page.locator(".hero p"), 0.8, 0.8);
    },
    board: async () => {
      await moveTo(page.locator("th").nth(5));
      await sleep(1200);
      await moveTo(page.locator("th").nth(8));
      await sleep(800);
      await scroll(260);
      await moveTo(page.locator("td .pill.open, td .pill.closed").first());
    },
    gap: async () => {
      await click(page.locator("tr.clickable").filter({ hasText: "SHAZ" }).first());
      await page.waitForSelector(".gapchart svg");
      await sleep(400);
      await page.locator("tr.detail").scrollIntoViewIfNeeded();
      await scroll(120, 8);
      await sleep(600);
      await moveTo(page.locator(".gapchart .bar.over").first());
    },
    wallet: async () => {
      await scroll(-1200, 15);
      await click(page.getByRole("button", { name: "My positions" }));
      await sleep(700);
      await moveTo(page.locator(".search input"), 0.3);
      await sleep(600);
      await click(page.getByText("Try an example wallet"));
      await page.waitForSelector(".card", { timeout: 300000 });
    },
    verdict: async () => {
      const v = page.locator(".callout").filter({ hasText: "Biggest risk" }).first();
      await v.scrollIntoViewIfNeeded();
      await scroll(150, 8);
      await moveTo(v, 0.1, 0.5);
      await sleep(1000);
      await moveTo(v, 0.7, 0.5, 50);
    },
    scenario: async () => {
      const r = page.locator(".scenario input[type=range]");
      await r.scrollIntoViewIfNeeded();
      await scroll(200, 8);
      const b = await r.boundingBox();
      const at = (v) => b.x + 8 + ((v + 20) / 40) * (b.width - 16);
      await move(at(0), b.y + b.height / 2);
      await page.mouse.down();
      for (let v = 0; v >= -8; v--) { await move(at(v), b.y + b.height / 2, 6); await sleep(160); }
      await page.mouse.up();
      await sleep(3800);
      await page.mouse.down();
      for (let v = -8; v <= 8; v++) { await move(at(v), b.y + b.height / 2, 4); await sleep(90); }
      await page.mouse.up();
      await sleep(2500);
      await page.mouse.down();
      for (let v = 8; v >= 0; v--) { await move(at(v), b.y + b.height / 2, 3); await sleep(50); }
      await page.mouse.up();
    },
    card: async () => {
      const c = page.locator(".card").first();
      await c.scrollIntoViewIfNeeded();
      await page.evaluate(() => { const el = document.querySelector(".card"); window.scrollTo({ top: el.getBoundingClientRect().top + scrollY - 70 }); });
      await moveTo(c.locator(".kv"), 0.3, 0.45);
      await sleep(1400);
      await moveTo(c.locator(".gauge"), 0.4, 0.5);
    },
    protect: async () => {
      const c = page.locator(".card").first();
      await click(c.getByText("Protect with a stop-loss"));
      await sleep(600);
      await page.evaluate(() => { const el = document.querySelector(".protect"); window.scrollTo({ top: el.getBoundingClientRect().top + scrollY - 260, behavior: "smooth" }); });
      await sleep(900);
      await moveTo(c.locator(".protect input"));
      await sleep(900);
      await moveTo(c.locator(".protect"), 0.5, 0.85);
    },
    alerts: async () => {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
      await sleep(900);
      await click(page.getByText("🔔 Alert me"));
      await sleep(1500);
      await click(page.getByText("Copy share link"));
    },
    proof: async () => {
      await click(page.getByRole("button", { name: "Does it work?" }));
      await page.waitForSelector(".calib svg");
      await sleep(500);
      await scroll(240, 10);
      await moveTo(page.locator(".stat").nth(0));
      await sleep(1600);
      await moveTo(page.locator(".stat").nth(1));
      await sleep(2000);
      await moveTo(page.locator(".stat").nth(2));
    },
    calib: async () => {
      await page.locator(".calib").scrollIntoViewIfNeeded();
      await scroll(300, 10);
      const pts = page.locator(".calib .pt.s1");
      const n = await pts.count();
      for (let i = 2; i < n; i++) { await moveTo(pts.nth(i)); await sleep(800); }
    },
    reopens: async () => {
      await scroll(560, 18);
      await moveTo(page.locator(".panel").nth(1).locator("tbody tr").nth(2), 0.75);
      await sleep(1200);
      await scroll(330, 12);
      await moveTo(page.locator(".panel").nth(1).locator("table").nth(1).locator("tbody tr").first(), 0.6);
    },
    end: async () => {
      await card(`<div style="font-size:56px;font-weight:800"><span style="color:#22d3ee">Gap</span>Guard</div>
        <div style="font-size:24px;color:#8a96b2;margin-top:10px">Liquidation risk for Phoenix perps on Solana</div>
        <div style="font-size:22px;margin-top:34px;line-height:1.8">Live: <b style="color:#22d3ee">gauravrai1704.github.io/comp</b><br>Code: <b style="color:#22d3ee">github.com/gauravrai1704/comp</b></div>
        <div style="font-size:16px;color:#8a96b2;margin-top:26px">Built for the Solana Perps &amp; Prediction Markets hackathon · open source · not financial advice</div>`);
    },
  };

  for (const s of SCENES) {
    const start = (Date.now() - t0) / 1000;
    if (s.id !== "problem") await sub(s.sub);
    await actions[s.id]();
    const need = (s.voice.split(/\s+/).length / 2.6) * 1000 + 600;
    const spent = Date.now() - t0 - start * 1000;
    if (record && spent < need) await sleep(need - spent);
    timeline.push({ id: s.id, start, end: (Date.now() - t0) / 1000, sub: s.sub, voice: s.voice });
    if (record) console.log(`${s.id.padEnd(9)} ${start.toFixed(1)}s`);
  }
  await sleep(record ? 1200 : 0);
  const video = page.video();
  await ctx.close();
  await browser.close();
  if (!record) fs.writeFileSync(CACHE, JSON.stringify(cache));
  else {
    fs.renameSync(await video.path(), path.join(OUT, "raw.webm"));
    fs.writeFileSync(path.join(OUT, "timeline.json"), JSON.stringify(timeline, null, 1));
  }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  console.log("fixed time", new Date(FIXED_TIME).toISOString());
  if (!process.argv.includes("--replay-only")) { console.log("pass 1: caching data"); await run(false); }
  console.log("pass 2: recording");
  await run(true);
})();

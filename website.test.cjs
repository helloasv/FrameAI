const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { syncAssetVersions } = require("./version-assets.cjs");

const read = (name) => fs.readFileSync(path.join(__dirname, name), "utf8");
const moduleUri = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const assetVersion = (source) =>
  createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex").slice(0, 12);

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "frameai-asset-versions-"));
try {
  const original = '<!doctype html>\r\n<link href="styles.css">\r\n<script src="/store.js"></script>\r\n<script src="./app.js"></script>\r\n';
  fs.writeFileSync(path.join(fixture, "index.html"), original);
  fs.writeFileSync(path.join(fixture, "styles.css"), "body {\r\n}\r\n");
  fs.writeFileSync(path.join(fixture, "store.js"), "export {};\r\n");
  fs.writeFileSync(path.join(fixture, "app.js"), "export {};\r\n");
  fs.writeFileSync(path.join(fixture, "order-qr.js"), "export {};\r\n");
  assert.equal(syncAssetVersions(fixture), true);
  const expected = original
    .replace('href="styles.css"', `href="styles.css?v=${assetVersion("body {\n}\n")}"`)
    .replace('src="/store.js"', `src="/store.js?v=${assetVersion("export {};\n")}"`);
  assert.equal(fs.readFileSync(path.join(fixture, "index.html"), "utf8"), expected);
  assert.equal(syncAssetVersions(fixture), false, "versioning is idempotent");
  fs.writeFileSync(path.join(fixture, "store.js"), "export {};\n");
  assert.equal(syncAssetVersions(fixture), false, "CRLF and LF assets use the same version");
  fs.appendFileSync(path.join(fixture, "store.js"), "// changed\n");
  assert.equal(syncAssetVersions(fixture), true, "asset changes refresh existing versions");
  assert.equal(
    fs.readFileSync(path.join(fixture, "index.html"), "utf8"),
    expected.replace(assetVersion("export {};\n"), assetVersion("export {};\n// changed\n")),
  );
  fs.writeFileSync(path.join(fixture, "app.js"), 'export const qr = () => import("./order-qr.js");\r\n');
  fs.writeFileSync(path.join(fixture, "store.js"), 'import "./app.js"; import("./order-qr.js");\r\n');
  assert.equal(syncAssetVersions(fixture), true);
  const graphBefore = fs.readFileSync(path.join(fixture, "index.html"), "utf8");
  fs.appendFileSync(path.join(fixture, "order-qr.js"), "// changed\n");
  assert.equal(syncAssetVersions(fixture), true, "leaf changes update the import graph and entry");
  for (const file of ["app.js", "store.js"])
    assert.ok(fs.readFileSync(path.join(fixture, file), "utf8").includes(
      `./order-qr.js?v=${assetVersion(fs.readFileSync(path.join(fixture, "order-qr.js"), "utf8"))}`));
  assert.notEqual(fs.readFileSync(path.join(fixture, "index.html"), "utf8"), graphBefore);
  assert.equal(syncAssetVersions(fixture), false, "nested import versioning is idempotent");
  const missingScript = original.replace('src="/store.js"', 'src="/other.js"');
  fs.writeFileSync(path.join(fixture, "index.html"), missingScript);
  assert.throws(() => syncAssetVersions(fixture), /Expected one src reference/);
  assert.equal(
    fs.readFileSync(path.join(fixture, "index.html"), "utf8"),
    missingScript,
    "missing references fail without partially writing index.html",
  );
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}

(async () => {
  const html = read("index.html");
  const dom = new JSDOM(html, { url: "https://frameai.invalid/" });
  const { document, HTMLDialogElement } = dom.window;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new dom.window.Event("close"));
  };
  const { groups, titles, mountShop } = await import(moduleUri(read("app.js")));
  let shop;
  try {
    assert.deepEqual(
      groups.map((group) => group.name),
      ["ChatGPT", "Claude", "Google AI"],
    );
    assert.equal(titles.size, 15);
    assert.ok(titles.has("codex-credits"));
    const python = fs.readFileSync(
      path.join(__dirname, "../booking/booking.py"),
      "utf8",
    );
    const backendIds = [
      ...python.match(/SERVICE_IDS = \(([\s\S]*?)\)/)[1].matchAll(/"([^"]+)"/g),
    ].map((match) => match[1]);
    assert.deepEqual(
      [...titles.keys()].sort(),
      backendIds.sort(),
      "storefront IDs match the booking backend",
    );
    const items = [...titles.keys()].map((id) => ({
      id,
      price: { install: 29, setup: 59, "chatgpt-plus": 139 }[id] ?? null,
    }));
    shop = mountShop(document.querySelector("#membership"), {
      catalog: async () => ({ status: 200, body: { items } }),
      submit: async () => {
        throw new Error("resource check must not submit");
      },
    });
    await shop.refresh();
    assert.equal(document.querySelectorAll(".ms-card").length, 3);
    assert.equal(document.querySelectorAll("[data-item]").length, 15);
    assert.deepEqual(
      [...document.querySelectorAll(".ms-card h2")].map(
        (node) => node.textContent,
      ),
      ["ChatGPT", "Claude", "Google AI"],
    );
    for (const { id, price } of items) {
      const button = document.querySelector(`[data-item="${id}"]`);
      assert.equal(button.disabled, false, id);
      assert.equal(
        button.querySelector(".ms-price").textContent,
        price === null ? "询价" : "¥" + price,
      );
      assert.equal(
        button.getAttribute("aria-label"),
        titles.get(id) +
          " · " +
          (id === "codex-credits"
            ? "250 点 / 份 · 需已有可用订阅"
            : ["install", "setup"].includes(id)
              ? "1 次指导 / 份"
              : "1 个月 / 份") +
          " · " +
          (price === null ? "询价" : "¥" + price) +
          " · " +
          (price === null ? "询价" : "购买"),
      );
      assert.equal(
        button.querySelector(".ms-action").textContent,
        price === null ? "询价" : "购买",
      );
    }
    assert.equal(document.querySelector(".ms-load").hidden, true);
    assert.match(document.querySelector(".market-foot").textContent, /公测 5/);
    assert.equal(document.querySelector(".ms-orders").textContent, "我的订单");
    assert.equal(
      document.querySelectorAll("dialog")[1].className,
      "ms-orders-modal",
    );
    assert.equal(titles.get("claude-max"), "Claude Max 5×");
    assert.match(titles.get("codex-credits"), /250 点/);
    assert.equal(
      document.querySelector(".ms-intro h1").textContent,
      "AI 会员与点数",
    );
    assert.match(read("booking.css"), /prefers-reduced-motion/);
    assert.match(read("styles.css"), /prefers-reduced-motion/);
    assert.match(
      document.querySelector(".ms-note").textContent,
      /无需提供密码或验证码/,
    );
    for (const file of [
      "styles.css",
      "store.js",
      "app.js",
      "logo.svg",
      "admin.html",
      "admin.css",
      "admin.js",
      "order-qr.js",
    ]) {
      assert.ok(fs.statSync(path.join(__dirname, file)).isFile(), file);
    }
    assert.equal(
      document.querySelector(`script[src="/store.js?v=${assetVersion(read("store.js"))}"]`).type,
      "module",
    );
    assert.ok(read("store.js").includes(`from "./app.js?v=${assetVersion(read("app.js"))}"`));
    for (const file of ["app.js", "store.js"])
      assert.ok(read(file).includes(`./order-qr.js?v=${assetVersion(read("order-qr.js"))}`));
    assert.ok(document.querySelector(`link[href="styles.css?v=${assetVersion(read("styles.css"))}"]`));
    assert.ok(document.querySelector('a[data-go="orders"]'));
    assert.ok(document.querySelector('[data-go="contact"]'));
    assert.equal(document.querySelector('script[src="booking.js"]'), null);
    for (const file of [
      "FrameAI-CC-4.0.62-win-x64.zip",
      "SHA256SUMS.txt",
      "FrameAI-CC-4.0.62-source.zip",
    ]) {
      assert.ok(document.querySelector(`a[href="downloads/${file}"]`), file);
    }
    for (const url of [
      "https://github.com/helloasv/FrameAI",
      "https://github.com/farion1231/cc-switch",
    ]) {
      const anchor = document.querySelector(`a[href="${url}"]`);
      assert.equal(anchor.target, "_blank");
      assert.match(anchor.rel, /noopener/);
      assert.match(anchor.rel, /noreferrer/);
    }
    assert.equal(
      document.querySelectorAll('script[src^="http"], img[src^="http"]').length,
      0,
    );
    for (const link of document.querySelectorAll('link:not([rel="canonical"])'))
      assert.ok(!/^https?:/.test(link.getAttribute("href")));
    for (const anchor of document.querySelectorAll('a[href^="#"]'))
      assert.ok(
        anchor.dataset.go || document.getElementById(anchor.hash.slice(1)),
      );
    console.log(
      "Website checks passed: shared ESM storefront, 15 backend-matched services, live prices/inquiry, local resources and downloads.",
    );
  } finally {
    shop?.destroy();
    dom.window.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

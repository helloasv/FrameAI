const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function syncAssetVersions(directory = __dirname) {
  const indexPath = path.join(directory, "index.html");
  const html = fs.readFileSync(indexPath, "utf8");
  let updated = html;
  const pending = new Map();
  const versionOf = (source) => createHash("sha256")
    .update(source.replace(/\r\n/g, "\n")).digest("hex").slice(0, 12);
  const sources = new Map(["order-qr.js", "app.js", "store.js"].map((file) =>
    [file, fs.readFileSync(path.join(directory, file), "utf8")]));
  // Version leaves before their importers so each entry identifies its full graph.
  for (const [file, dependency] of [["app.js", "order-qr.js"], ["store.js", "app.js"], ["store.js", "order-qr.js"]]) {
    const source = sources.get(file);
    const pattern = new RegExp(`(["'])\\./${dependency.replace(/\./g, "\\.")}(?:\\?v=[0-9a-f]{12})?(["'])`, "g");
    const next = source.replace(pattern, (_, quote, end) =>
      `${quote}./${dependency}?v=${versionOf(sources.get(dependency))}${end}`);
    sources.set(file, next);
    if (next !== source) pending.set(file, next);
  }
  for (const [file, attribute, url] of [
    ["styles.css", "href", "styles.css"],
    ["store.js", "src", "/store.js"],
  ]) {
    const source = sources.get(file) ?? fs.readFileSync(path.join(directory, file), "utf8");
    const version = createHash("sha256")
      .update(source.replace(/\r\n/g, "\n"))
      .digest("hex")
      .slice(0, 12);
    const escapedUrl = url.replace(/\./g, "\\.");
    const pattern = new RegExp(
      `(\\b${attribute}=["'])${escapedUrl}(?:\\?v=[0-9a-f]{12})?(["'])`,
      "g",
    );
    let matches = 0;
    updated = updated.replace(pattern, (_, prefix, quote) => {
      matches += 1;
      return `${prefix}${url}?v=${version}${quote}`;
    });
    if (matches !== 1) {
      throw new Error(`Expected one ${attribute} reference to ${url}, found ${matches}`);
    }
  }
  for (const [file, source] of pending) fs.writeFileSync(path.join(directory, file), source);
  if (updated !== html) fs.writeFileSync(indexPath, updated);
  return updated !== html || pending.size > 0;
}

if (require.main === module) {
  console.log(syncAssetVersions() ? "Updated asset versions." : "Asset versions are current.");
}

module.exports = { syncAssetVersions };

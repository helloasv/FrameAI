const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function syncAssetVersions(directory = __dirname) {
  const indexPath = path.join(directory, "index.html");
  const html = fs.readFileSync(indexPath, "utf8");
  let updated = html;
  for (const [file, attribute, url] of [
    ["styles.css", "href", "styles.css"],
    ["store.js", "src", "/store.js"],
  ]) {
    const source = fs.readFileSync(path.join(directory, file), "utf8");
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
  if (updated !== html) fs.writeFileSync(indexPath, updated);
  return updated !== html;
}

if (require.main === module) {
  console.log(syncAssetVersions() ? "Updated asset versions." : "Asset versions are current.");
}

module.exports = { syncAssetVersions };

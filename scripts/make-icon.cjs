const fs = require("node:fs");
const sharp = require("sharp");
const pngToIco = require("png-to-ico");

// ── Build multi-size icon.ico from build/icon.png ──

(async () => {
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const pngs = await Promise.all(
    sizes.map((s) =>
      sharp("build/icon.png").resize(s, s, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
    )
  );
  fs.writeFileSync("build/icon.ico", await (pngToIco.default || pngToIco)(pngs));
})();

import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

const SHIPPED = ["three", "fflate", "fast-png", "iobuffer", "@fontsource-variable/sofia-sans-condensed", "@fontsource-variable/sofia-sans-extra-condensed"];

// no network at all, so dropped files cannot leave the page
const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; worker-src blob:; base-uri 'none'; form-action 'none'";

/** Puts everything into one page that also runs from disk, and a second copy to download. */
function singleFile(): Plugin {
  return {
    name: "single-file",
    apply: "build",
    enforce: "post",
    generateBundle(_, bundle) {
      const page = bundle["index.html"];
      if (page?.type !== "asset") throw new Error("no index.html in the build");
      let html = String(page.source);
      for (const [name, file] of Object.entries(bundle)) {
        if (file === page) continue;
        if (file.type === "chunk") {
          html = html.replace(/<script type="module"[^>]*><\/script>/, () => `<script type="module">${file.code.replaceAll("</script", "<\\/script")}</script>`);
        } else if (name.endsWith(".css")) {
          html = html.replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${file.source}</style>`);
        } else throw new Error(`${name} does not fit into the page`);
        delete bundle[name];
      }
      const licenses = SHIPPED.map((p) => `${p}\n\n${readFileSync(`node_modules/${p}/LICENSE`, "utf8").trim()}`).join("\n\n\n");
      const icon = readFileSync("src/icon.svg");
      this.emitFile({ type: "asset", fileName: "icon.svg", source: icon });
      html = html
        .replace('href="data:,"', `href="data:image/svg+xml;base64,${icon.toString("base64")}"`)
        .replace('<meta charset="utf-8" />', (m) => `${m}\n    <meta http-equiv="Content-Security-Policy" content="${POLICY}" />`)
        .replace("</body>", () => `  <script type="text/plain" id="licenses">\n${licenses}\n</script>\n  </body>`);
      page.source = html;
      this.emitFile({ type: "asset", fileName: "color-changer.html", source: html });
    },
  };
}

export default defineConfig({
  base: "./",
  build: { assetsInlineLimit: Number.MAX_SAFE_INTEGER, chunkSizeWarningLimit: 2000, modulePreload: false },
  plugins: [singleFile()],
});

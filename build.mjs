import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

mkdirSync("dist", { recursive: true });
for (const name of ["assets", "styles.css", "camaras.html", "camaras.js", "camaras.css", "home.css", "home.js", "familias.js", "prueba-local.js", "monitor.html", "management.js", "monitor.js",
  "account.js", "admin.js", "dashboard.js", "portal.js", "presence.js", "records.js", "viewer.js"]) {
  cpSync(name, "dist/" + name, { recursive: true });
}
cpSync("node_modules/hls.js/dist/hls.light.min.js", "dist/hls.js");
cpSync("node_modules/hls.js/LICENSE", "dist/hls.LICENSE");
// Keep the original GitHub Pages demo separate from authenticated playback.
const demo = readFileSync("index.html", "utf8")
  .replace("Kids House · Portal de familias", "Maqueta · Kids House")
  .replace("Ingresa para consultar tu jornada y abrir tus cámaras.", "Demostración con videos ficticios. Usa solo datos de prueba.")
  .replace('<a href="#inicio">Volver arriba</a>', '<a href="/camaras">Volver a cámaras</a>');
writeFileSync("dist/maqueta.html", demo);

for (const name of ["ezuikit.js", "ezuikit_static"]) {
  cpSync("node_modules/ezuikit-js/" + name, "dist/" + name, {recursive:true});
}

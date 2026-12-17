import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Dev helper: serve ../data/basemap with HTTP Range support so PMTiles works locally without Caddy
function localBasemapPlugin(): Plugin {
  const basemapDir = path.resolve(__dirname, "../data/basemap");
  return {
    name: "local-basemap-range-server",
    configureServer(server) {
      server.middlewares.use("/basemap", (req, res, _next) => {
        const cleanPath = decodeURIComponent((req.url || "/").split("?")[0]);
        const fullPath = path.resolve(basemapDir, "." + cleanPath);
        if (!fullPath.startsWith(basemapDir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
          res.statusCode = 404;
          res.end("Not Found");
          return;
        }
        const stat = fs.statSync(fullPath);
        res.setHeader("Accept-Ranges", "bytes");
        if (fullPath.endsWith(".json")) res.setHeader("Content-Type", "application/json");
        else if (fullPath.endsWith(".png")) res.setHeader("Content-Type", "image/png");
        else if (fullPath.endsWith(".pbf")) res.setHeader("Content-Type", "application/x-protobuf");
        else res.setHeader("Content-Type", "application/octet-stream");

        if (req.method === "HEAD") {
          res.setHeader("Content-Length", stat.size);
          res.statusCode = 200;
          res.end();
          return;
        }

        const range = req.headers.range;
        if (range) {
          const match = /^bytes=(\d+)-(\d*)$/.exec(range);
          if (match) {
            const start = Number(match[1]);
            const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
            if (start >= stat.size || start > end) {
              res.statusCode = 416;
              res.end();
              return;
            }
            res.statusCode = 206;
            res.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
            res.setHeader("Content-Length", end - start + 1);
            fs.createReadStream(fullPath, { start, end }).pipe(res);
            return;
          }
        }
        res.setHeader("Content-Length", stat.size);
        fs.createReadStream(fullPath).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), localBasemapPlugin()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          maplibre: ["maplibre-gl", "pmtiles", "@protomaps/basemaps"],
          echarts: ["echarts"],
          terradraw: ["terra-draw", "terra-draw-maplibre-gl-adapter"],
        },
      },
    },
  },
  server: {
    allowedHosts: [".trycloudflare.com"],
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8080",
        changeOrigin: false,
      },
      "/healthz": {
        target: "http://127.0.0.1:8080",
        changeOrigin: false,
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
  },
});

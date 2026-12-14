import { createRequire } from "node:module";
import path from "node:path";
import type { NextConfig } from "next";

// Resolve the shared TypeScript helpers from the project when Node's native
// TypeScript loader reads this config, before Next has a TS alias resolver.
const projectRequire = createRequire(path.join(process.cwd(), "package.json"));
const { PHASE_DEVELOPMENT_SERVER } = projectRequire("next/constants") as typeof import("next/constants");
const { maskContentKeys } = projectRequire("./src/lib/content-key-mask.ts") as typeof import("./src/lib/content-key-mask");
const { devTestContentRewrites } = projectRequire("./scripts/lib/dev-test-content.ts") as typeof import("./scripts/lib/dev-test-content");

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");

// Other machines on the LAN testing `next dev` (e.g. NEXT_DEV_ORIGINS=192.168.1.196): Next blocks their dev requests otherwise
const devOrigins = (process.env.NEXT_DEV_ORIGINS || "").split(",").map((o) => o.trim()).filter(Boolean);

// A git worktree's node_modules live in the main checkout, outside the folder Turbopack takes as its root: name the
// main checkout here (NEXT_TURBOPACK_ROOT=/path/to/librecorsa) to build or run a worktree with Turbopack
const turbopackRoot = process.env.NEXT_TURBOPACK_ROOT;

// `npm run dev` lists RISE Motordrome, the LC26 and the LC25 (src/lib/hosted-content.ts), which a clone doesn't carry:
// a file of theirs that isn't in public/ is fetched from librecorsa.org, where they are hosted. Only the dev server: a
// static export has no rewrites, and the deployed site serves these from the R2 bucket itself.
const DEV_FETCHED_FOLDERS = ["/tracks/rwanda_official", "/tracks/rwanda_official_short", "/cars/f12026", "/lc26", "/cars/lc25"];
const devFetched: NextConfig["rewrites"] = async () => ({
  beforeFiles: [],
  afterFiles: [],
  // After public/: a contributor's own copy of a file wins
  fallback: [
    ...DEV_FETCHED_FOLDERS.map((dir) => ({ source: `${dir}/:path*`, destination: `https://librecorsa.org${dir}/:path*` })),
    ...(await devTestContentRewrites()),
  ],
});

// Matches public/_headers so `npm run dev` runs /play with crossOriginIsolated === true
const devHeaders: NextConfig["headers"] = async () => [
  {
    source: "/play",
    headers: [
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
      { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
    ],
  },
  {
    source: "/_next/static/:path*",
    headers: [
      { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
      { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
    ],
  },
];

// The key the hosted models are sealed with (docs/HOSTED-CONTENT.md; CI's secret, or .env.local): the bundle gets it
// masked (src/lib/sealed-content.ts reads it), never as written. Without it the game can't open hosted models
const contentSeal = maskContentKeys(process.env.LIBRECORSA_CONTENT_KEY);

// One three.js for the whole bundle. Webpack looks for a package in every node_modules up the tree, including a
// node_modules inside node_modules, which Node skips: a copied node_modules carrying a link to another checkout's then
// gives the libraries' `three` (takram, postprocessing) a second copy, and their `instanceof WebGLRenderer` fails on the
// game's renderer (the physical sky stopped with "reading 'hasFeature'"). Every `three` request goes to the package
// Node finds from here.
const threeDir = path.dirname(path.dirname(projectRequire.resolve("three")));
const oneThree: Record<string, string> = {
  three$: path.join(threeDir, "build/three.module.js"),
  "three/webgpu$": path.join(threeDir, "build/three.webgpu.js"),
  "three/tsl$": path.join(threeDir, "build/three.tsl.js"),
  "three/addons": path.join(threeDir, "examples/jsm"),
  "three/examples/jsm": path.join(threeDir, "examples/jsm"),
  "three/src": path.join(threeDir, "src"),
};

const nextConfig = (phase: string): NextConfig => ({
  reactStrictMode: true,
  // Always set: with a `webpack` config and no `turbopack` one, Next 16 stops a default (Turbopack) `next dev` / `next build`
  turbopack: turbopackRoot ? { root: turbopackRoot } : {},
  ...(devOrigins.length ? { allowedDevOrigins: devOrigins } : {}),
  output: "export",
  env: {
    LC_CONTENT_SEAL: contentSeal,
    NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim() || "",
  },
  webpack: (config: { resolve: { alias: Record<string, unknown> } }) => {
    config.resolve.alias = { ...config.resolve.alias, ...oneThree };
    return config;
  },
  images: {
    unoptimized: true,
  },
  ...(basePath
    ? {
        basePath,
        assetPrefix: `${basePath}/`,
      }
    : {}),
  ...(phase === PHASE_DEVELOPMENT_SERVER ? { rewrites: devFetched, headers: devHeaders } : {}),
});

export default nextConfig;

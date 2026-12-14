// SPDX-License-Identifier: AGPL-3.0-or-later
const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || '').replace(/\/+$/, '');
/** @type {import('next').NextConfig} */
const config = {
  output: 'export',
  env: { NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim() || '' },
  reactStrictMode: true,
  images: { unoptimized: true },
  ...(basePath ? { basePath, assetPrefix: basePath + '/' } : {}),
};
export default config;

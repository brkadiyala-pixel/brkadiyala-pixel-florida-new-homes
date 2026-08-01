import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

export default defineConfig({
  site: 'https://floridanewhomes.info',
  output: 'static',
  integrations: [sitemap()],
  compressHTML: true,
  trailingSlash: 'never',
  build: { format: 'file' },
});

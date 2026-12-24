import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { phoneLink } from './phone-link.ts';

export default defineConfig({
  // Relative asset URLs so the build works at the root of a domain and under
  // a sub-path (GitHub Pages project sites) without a rebuild.
  base: './',
  plugins: [react(), phoneLink()],
  // The voice worker loads parts of itself on demand.
  worker: { format: 'es' },
});

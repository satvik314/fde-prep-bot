import { defineConfig } from 'vite';

// Port 3000 on 127.0.0.1 matches the local Supabase Auth `site_url`
// (supabase/config.jsonc), so magic-link sign-ins redirect back to the app.
export default defineConfig({
  server: { host: '127.0.0.1', port: 3000, strictPort: true },
  preview: { host: '127.0.0.1', port: 3000, strictPort: true },
});

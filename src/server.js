import dns from 'node:dns';
import { createApp } from './app.js';
import { env } from './config/env.js';

// Prefer IPv4 first to avoid Node/undici IPv6 stall -> "TypeError: fetch failed" on Windows/cloud hosts
dns.setDefaultResultOrder('ipv4first');

const app = createApp();

app.listen(env.PORT, () => {
  console.log(`ResearchX AI backend running on http://localhost:${env.PORT}`);
});

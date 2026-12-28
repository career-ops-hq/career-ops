import { register } from 'node:module';

register('./fake-playwright-hook.mjs', import.meta.url);

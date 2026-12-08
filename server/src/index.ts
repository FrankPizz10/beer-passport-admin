// Server entrypoint. Listening only; app assembly lives in app.ts.
import dotenv from 'dotenv';
if (process.env.LOCAL_ADMIN_DEV !== 'true') dotenv.config();
import { createApp } from './app';
import { logStartup } from './observability';

const port = Number(process.env.PORT || 4100);
const host = process.env.HOST;
const app = createApp();
const onListening = () => logStartup(port);
if (host) app.listen(port, host, onListening);
else app.listen(port, onListening);

// Server entrypoint. Listening only; app assembly lives in app.ts.
import dotenv from 'dotenv';
dotenv.config();
import { createApp } from './app';
import { logStartup } from './observability';

const port = Number(process.env.PORT || 4100);
const app = createApp();
app.listen(port, () => {
  logStartup(port);
});

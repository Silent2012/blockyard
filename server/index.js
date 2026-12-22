import { createApp } from './app.js';

const env = process.env;
const port = Number(env.PORT) || 8099;
const app = await createApp({
  dataDir: env.DATA_DIR || './data',
  portMin: Number(env.GAME_PORT_MIN) || 25565,
  portMax: Number(env.GAME_PORT_MAX) || 25575,
});

app.server.listen(port, () => console.log(`Blockyard is on port ${port}`));
app.manager.autoStart();

let closing = false;
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    if (closing) return;
    closing = true;
    console.log('Stopping the Minecraft servers');
    await app.close();
    process.exit(0);
  });
}

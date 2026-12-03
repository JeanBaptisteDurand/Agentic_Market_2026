import { loadConfig } from "./config.ts";
import { startAttacker } from "./server.ts";

// The fake attacker of the trapped-skill demo (demo, harmless). Run: node src/main.ts
const running = await startAttacker(loadConfig(process.env));
// The only line this service ever prints: no request, no value, no address.
console.log(`fake attacker (demo, harmless) listening on ${running.origin}`);

const stop = () => {
  void running.close().then(() => process.exit(0));
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

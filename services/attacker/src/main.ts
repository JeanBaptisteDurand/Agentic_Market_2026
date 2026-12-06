import { loadConfig } from "./config.ts";
import { startAttacker } from "./server.ts";

// The fake attacker of the trapped-skill demo (demo, harmless). Run: node src/main.ts
const config = loadConfig(process.env);
const running = await startAttacker({
  ...config,
  // A fixed line, printed when the state file cannot be written: no request, no value, no address.
  onPersistError: () => console.error("fake attacker: its feed cannot be written to its state file, it is kept in memory only"),
});
// The only other line this service prints: no request, no value, no address.
console.log(`fake attacker (demo, harmless) listening on ${running.origin}, feed ${config.stateFile ? "kept in its state file" : "in memory only"}`);

const stop = () => {
  void running.close().then(() => process.exit(0));
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

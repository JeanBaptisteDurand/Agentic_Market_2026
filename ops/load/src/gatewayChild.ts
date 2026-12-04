/**
 * The gateway alone in its own Node process (`fork`), so that its memory is measured without the
 * load's clients: the parent sends the load, the child answers `stats` with its own numbers.
 * Started by `startGatewayChild` (gatewayProcess.ts); never run by hand.
 */
import { gatewayWorld } from "./gatewayWorld.ts";
import { collectGarbage, memory } from "./harness.ts";

type Command = { id: number; type: "stats" | "hold" | "release" | "gc" };

const options = JSON.parse(process.argv[2] ?? "{}") as Parameters<typeof gatewayWorld>[0];
const world = await gatewayWorld(options);
let peakRss = process.memoryUsage().rss;
setInterval(() => {
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
}, 50).unref();

process.on("message", (raw) => {
  const command = raw as Command;
  if (command.type === "hold") world.provider.holding = true;
  if (command.type === "release") world.provider.release();
  if (command.type === "gc") {
    collectGarbage();
    collectGarbage();
    peakRss = process.memoryUsage().rss;
  }
  process.send?.({
    id: command.id,
    data: { memory: memory(), peakRssMb: Math.round((peakRss / 1_048_576) * 10) / 10, largeHeld: world.front.largeHeld(), providerCalls: world.provider.calls, settled: world.facilitator.settled.length },
  });
});
process.on("disconnect", () => {
  void world.close().then(() => process.exit(0));
});
process.send?.({ id: 0, data: { origin: world.origin, hpke: Buffer.from(world.machine.keys.hpke.publicKey).toString("hex") } });

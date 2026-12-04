/**
 * The generic driver (trapped-demo, and any creator's skill built on our template): one command.
 *
 * `/in` holds the input files under the gate's names and `/in/job.json`, which names them by the
 * manifest's inputs: `{ "<files input>": ["<input>-1<ext>", …], "<text input>": "…", "run": "<id>" }`
 * (`run` only when the caller gave a demo run id). The worker writes the outputs in `/out` under
 * the names of the gate config, and exits 0 (done), 2 (refused) or anything else (failed).
 */
import { writeInputFile } from "../worker.ts";
import { exitProblem, outputProblem, readOutputs, writeJsonFile, type Driver } from "./types.ts";

export const JOB_FILE = "job.json";

export const singleDriver: Driver = {
  check() {},
  async run({ inputs, manifest, config, worker, signal }) {
    const job: Record<string, unknown> = {};
    for (const [name, files] of Object.entries(inputs.files)) {
      for (const file of files) await writeInputFile(worker.inDir, file.name, file.bytes);
      job[name] = files.map((f) => f.name);
    }
    for (const [name, text] of Object.entries(inputs.texts)) job[name] = text;
    if (inputs.run !== null) job["run"] = inputs.run;
    await writeJsonFile(worker.inDir, JOB_FILE, job);
    if (signal.aborted) throw new Error("aborted");
    const exit = await worker.run(config.worker.mode, signal);
    const problem = exitProblem(exit);
    if (problem) return problem;
    try {
      return { status: 200, body: { outputs: await readOutputs(worker.outDir, manifest, config) } };
    } catch (error) {
      return outputProblem(error);
    }
  },
};

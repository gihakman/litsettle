import { bootAgent } from "../common/agent.js";
import { sleep } from "../common/runtime.js";
import { PROD } from "./config.js";

const RUNS = ["dobijd", "dqukn1", "dqurok"];

async function main() {
  for (const run of RUNS) {
    console.log("[rescue] resuming hireclient-" + run);

    const s = await bootAgent({
      name: "hireclient-" + run,
      nametag: "ussp_hire_" + run,
      rootDir: PROD.rootDir,
      deviceId: "hire-" + run,
    });

    for (let i = 0; i < 4; i++) {
      await s.payments.resumeOpenIntents();
      await sleep(4000);
    }

    console.log("[rescue] " + run + " done");
  }

  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
